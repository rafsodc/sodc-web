import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { closure, owner, median, sha256, sourceSnapshot as appSnapshot } from './section-intent-model.mjs';
export { assertFreshOutput, reserveReportOutput, resourceTotals, sha256, validateAssetBinding } from './section-intent-model.mjs';

// The production graph also imports this shared Functions helper. Bind it and
// copied public assets as well as the app/config inputs used by earlier runs.
export function sourceSnapshot(directory) {
  const files = { ...appSnapshot(directory).files };
  const add = relative => { files[relative] = sha256(readFileSync(path.join(directory, relative))); };
  add('functions/src/shared/attendeeFilters.ts');
  const walk = relative => {
    for (const entry of readdirSync(path.join(directory, relative), { withFileTypes: true })) {
      const next = `${relative}/${entry.name}`;
      if (entry.isDirectory()) walk(next);
      else if (entry.isFile()) add(next);
      else throw new Error('nonregular-public-input');
    }
  };
  walk('public');
  const sorted = Object.fromEntries(Object.entries(files).sort(([left], [right]) => left.localeCompare(right)));
  return { sha256: sha256(JSON.stringify(sorted)), files: sorted };
}

export const modules = Object.freeze({
  manager: 'src/features/admin/components/SectionEventsManager.tsx',
  route: 'src/features/admin/components/SectionAdminPage.tsx',
  composer: 'src/features/admin/components/SendAnnouncementPage.tsx',
  editor: 'src/features/admin/components/TemplateEditor.tsx',
  history: 'src/features/admin/components/AnnouncementSendHistory.tsx',
  markdown: 'src/shared/components/SafeMarkdown.tsx',
  inactiveManager: 'src/features/guests/MemberTicketsManager.tsx',
  inactiveParent: 'src/features/guests/SectionGuestManager.tsx',
});
export function graphGroups(graph) {
  const startup = closure(graph, graph.entries);
  const initial = closure(graph, [...graph.entries, owner(graph, modules.route), owner(graph, modules.manager)]);
  const communicationsOwner = owner(graph, modules.composer);
  const directCommunications = closure(graph, [...initial, communicationsOwner]);
  const moduleOwners = Object.fromEntries(Object.entries(modules).map(([name, module]) => [name,
    Object.keys(graph.assets).filter(file => Object.hasOwn(graph.assets[file].modules ?? {}, module))]));
  return { startup, initial, directCommunications, communicationsOwner,
    communicationsBeyondManagement: directCommunications.filter(file => !initial.includes(file)), moduleOwners };
}
export const journeys = Object.freeze(['cold-list', 'overview-to-communications', 'direct-communications']);
export function summarize(samples, profiles, selectedJourneys) {
  return profiles.flatMap(profile => selectedJourneys.map(journey => {
    const maps = Object.fromEntries(['baseline', 'candidate'].map(variant => [variant, new Map()]));
    for (const sample of samples.filter(item => item.profile === profile && item.journey === journey && item.status === 'passed')) {
      if (!Object.hasOwn(maps, sample.variant) || !Number.isInteger(sample.pair) || maps[sample.variant].has(sample.pair)) throw new Error('invalid-or-duplicate-pair');
      maps[sample.variant].set(sample.pair, sample);
    }
    const pairIds = [...maps.baseline.keys()].filter(pair => maps.candidate.has(pair)).sort((a, b) => a - b);
    const row = { profile, journey, pairedSamples: pairIds.length, pairIds,
      unmatchedPairs: Object.fromEntries(Object.entries(maps).map(([variant, values]) => [variant, [...values.keys()].filter(pair => !pairIds.includes(pair))])), metrics: {} };
    for (const metric of ['coldReadyMs', 'clickToReadyMs', 'totalJourneyReadyMs', 'coldAssetBytes', 'activationAssetBytes', 'totalAssetBytes', 'coldAssetRequests', 'activationAssetRequests']) {
      const values = Object.fromEntries(Object.entries(maps).map(([variant, entries]) => [variant, new Map([...entries].filter(([, sample]) => sample.metrics[metric] != null).map(([pair, sample]) => {
        const value = sample.metrics[metric];
        if (!Number.isFinite(value) || value < 0) throw new Error('invalid-metric');
        return [pair, value];
      }))]));
      const matching = pairIds.filter(pair => values.baseline.has(pair) && values.candidate.has(pair));
      const pairedDifferences = matching.map(pair => values.candidate.get(pair) - values.baseline.get(pair));
      row.metrics[metric] = { baselineMedian: median([...values.baseline.values()]), candidateMedian: median([...values.candidate.values()]),
        pairedSamples: matching.length, pairIds: matching, pairedDifferenceMedian: median(pairedDifferences), pairedDifferences };
    }
    return row;
  }));
}
