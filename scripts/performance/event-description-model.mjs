import { closure, owner, median } from './section-intent-model.mjs';
export { assertFreshOutput, reserveReportOutput, resourceTotals, sha256, validateAssetBinding, sourceSnapshot } from './event-communications-model.mjs';

// Invented public prose, not a copy of an existing event or private account data.
export const description = "# Temporary Dev performance fixture\n\nTemporary Dev performance fixture for issue #650. This is synthetic event content, not a real invitation. No bookings, payments or emails are part of this event. Temporary Dev performance fixture for issue #650. This is synthetic event content, not a real invitation. No bookings, payments or emails are part of this event. Temporary Dev performance fixture for issue #650. This is synthetic event content, not a real invitation. No bookings, payments or emails are part of this event. Temporary Dev performance fixture for issue #650. This is synthetic event content, not a real invitation. No bookings, payments or emails are part of this event. Temporary Dev performance fixture for issue #650. This is synthetic event content, not a real invitation. No bookings, payments or emails are part of this event. Temporary Dev performance fixture for issue #650. This is synthetic event content, not a real invitation. No bookings, payments or emails are p\n\nEnd of synthetic event details.";
export const modules = Object.freeze({
  section: 'src/features/sections/components/SectionDetail.tsx',
  description: 'src/features/sections/components/EventDetailsContent.tsx',
});
export function graphGroups(graph) {
  const startup = closure(graph, graph.entries);
  const section = closure(graph, [...graph.entries, owner(graph, modules.section)]);
  const descriptionOwner = owner(graph, modules.description);
  const fullDescription = closure(graph, [...section, descriptionOwner]);
  return { startup, section, descriptionOwner, fullDescription,
    descriptionBeyondSection: fullDescription.filter(file => !section.includes(file)) };
}
export const metrics = Object.freeze(['clickToHeroFirstCorrectMs', 'clickToDescriptionFirstCorrectMs',
  'clickToDescriptionConfirmedMs', 'heroToDescriptionFirstCorrectMs', 'lastAssetToDescriptionFirstCorrectMs',
  'descriptionAssetRequests', 'descriptionEncodedBodyBytes']);
export function summarize(samples, profiles) {
  return profiles.flatMap(profile => ['first', 'warm'].map(phase => {
    const maps = { baseline: new Map(), candidate: new Map() };
    for (const sample of samples.filter(item => item.profile === profile && item.status === 'passed')) {
      if (!Object.hasOwn(maps, sample.variant) || !Number.isInteger(sample.pair) || sample.pair < 1 || maps[sample.variant].has(sample.pair)) throw new Error('invalid-or-duplicate-pair');
      maps[sample.variant].set(sample.pair, sample);
    }
    const pairIds = [...maps.baseline.keys()].filter(pair => maps.candidate.has(pair)).sort((a, b) => a - b);
    const row = { profile, phase, pairIds, unmatchedPairs: Object.fromEntries(Object.entries(maps).map(([variant, entries]) =>
      [variant, [...entries.keys()].filter(pair => !pairIds.includes(pair))])), metrics: {} };
    for (const metric of metrics) {
      const values = Object.fromEntries(Object.entries(maps).map(([variant, entries]) => [variant, new Map([...entries]
        .filter(([, sample]) => sample.metrics[phase][metric] != null).map(([pair, sample]) => {
          const value = sample.metrics[phase][metric];
          if (!Number.isFinite(value) || value < 0) throw new Error('invalid-metric');
          return [pair, value];
        }))]));
      const matching = pairIds.filter(pair => values.baseline.has(pair) && values.candidate.has(pair));
      const differences = matching.map(pair => values.candidate.get(pair) - values.baseline.get(pair));
      row.metrics[metric] = { baselineMedian: median([...values.baseline.values()]), candidateMedian: median([...values.candidate.values()]),
        pairIds: matching, differences, pairedDifferenceMedian: median(differences) };
    }
    return row;
  }));
}
