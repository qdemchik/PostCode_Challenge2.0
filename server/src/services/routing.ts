import { readFileSync } from 'node:fs';
import type { Shipment, ShipmentRoute } from '../types/index.js';
import { getState } from './store.js';

type Rule = [string, string, string, string, string, string, number, string, string];
const plan = JSON.parse(readFileSync(new URL('../../../data/routing-plan-114000.json', import.meta.url), 'utf8')) as {
  ranges: string[];
  rules: Rule[];
};

const countryCodes: Record<string, string> = {
  RU: '643', BY: '112', KZ: '398', KG: '417', AM: '51', TM: '795', UZ: '860',
  FR: '250', CZ: '203', CN: '156', GB: '826', DE: '276', MN: '496', HK: '344', US: '840',
};
const normalize = (value: string) => value.trim().toLowerCase().replaceAll('ё', 'е')
  .replace(/[–—]/g, '-').replace(/\s*-\s*/g, '-').replace(/\s+/g, ' ')
  .replace(/1-го/g, '1').replace(/^вгпо 1 кл\.?$/, 'вгпо 1 класса');

const ranges = plan.ranges.map((range) => range.split(',').filter(Boolean).map((entry) => {
  const [start, end = start] = entry.split('..').map(Number);
  return { start, end };
}));
const rules = new Map<string, Rule[]>();
for (const rule of plan.rules) {
  const key = rule.slice(0, 5).map((value) => normalize(String(value))).join('|');
  const matches = rules.get(key) ?? [];
  matches.push(rule);
  rules.set(key, matches);
}

export function isEligibleForDispatch(shipment: Shipment, now = Date.now()): boolean {
  return shipment.origin === 'Возврат' || shipment.origin === 'Досылка почты' ||
    (shipment.origin === 'Приём' && (shipment.source !== 'storage' || Date.parse(shipment.storageExpiresAt) <= now));
}

export function dispatchRefusal(shipment: Shipment): string {
  return shipment.source === 'storage' && shipment.origin !== 'Приём'
    ? 'не соответствует статусу: возврат, досылка или приём'
    : shipment.source === 'storage' ? 'Срок хранения в кладовой не истёк.' : 'Отправление не допущено к вывозу.';
}

const allDirections = [...new Map(plan.rules.map((rule) => {
  const [, , , , , , , containerDirection, waybillDirection] = rule;
  return [`${containerDirection}|${waybillDirection}`, { containerDirection, waybillDirection }] as const;
})).values()];
const planCounts = new Map<string, number>();
for (const [, , , , , , , container, waybill] of plan.rules) {
  const key = `${container}|${waybill}`;
  planCounts.set(key, (planCounts.get(key) ?? 0) + 1);
}

function suggestedRoute(candidates: ShipmentRoute[]) {
  const counts = new Map<string, number>();
  for (const shipment of Object.values(getState().shipments)) {
    if (!shipment.containerId) continue;
    const key = `${shipment.directionContainer}|${shipment.directionWaybill}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const key = (route: ShipmentRoute) => `${route.containerDirection}|${route.waybillDirection}`;
  const byHistory = candidates.some((route) => counts.has(key(route)));
  const frequency = byHistory ? counts : planCounts;
  const suggested = [...candidates].sort((first, second) =>
    (frequency.get(key(second)) ?? 0) - (frequency.get(key(first)) ?? 0) || key(first).localeCompare(key(second)))[0];
  return { suggested, suggestionSource: byHistory ? 'history' as const : 'plan' as const };
}

export function withDispatchDetails(shipment: Shipment, includeOperatorOptions = false): Shipment {
  const eligible = isEligibleForDispatch(shipment);
  const result = { ...shipment, isEligibleForDispatch: eligible,
    dispatchRefusal: eligible ? undefined : dispatchRefusal(shipment) };
  if (shipment.containerId) return result;
  if (shipment.operatorRoute) return {
    ...result, directionContainer: shipment.operatorRoute.containerDirection,
    directionWaybill: shipment.operatorRoute.waybillDirection, routingIssue: undefined, routingDetails: undefined,
  };

  const rank = shipment.mailRank ?? 'Без разряда';
  const key = [shipment.classification, shipment.kind, shipment.category, rank,
    shipment.method].map(normalize).join('|');
  const country = countryCodes[shipment.countryCode] ?? shipment.countryCode;
  const matched = new Map<string, [string, string]>();
  for (const rule of rules.get(key) ?? []) {
    const [, , , , , countries, range, container, waybill] = rule;
    if (countries && !countries.split(',').includes(country)) continue;
    if (!ranges[range].some(({ start, end }) => start <= shipment.destinationIndex && shipment.destinationIndex <= end)) continue;
    matched.set(`${container}|${waybill}`, [container, waybill]);
  }
  const route = matched.size === 1 ? matched.values().next().value : undefined;
  const candidates = matched.size || !includeOperatorOptions ? [...matched.values()]
    .map(([containerDirection, waybillDirection]) => ({ containerDirection, waybillDirection })) : allDirections;
  return {
    ...result,
    directionContainer: route?.[0] ?? '',
    directionWaybill: route?.[1] ?? '',
    routingIssue: route ? undefined : matched.size === 0 ? 'ROUTE_NOT_FOUND' : 'ROUTE_AMBIGUOUS',
    routingDetails: route ? undefined : {
      rank,
      countryCode: country,
      candidates,
      ...(includeOperatorOptions ? suggestedRoute(candidates) : {}),
    },
  };
}
