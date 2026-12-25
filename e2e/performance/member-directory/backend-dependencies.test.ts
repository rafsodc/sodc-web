import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import https from 'node:https';
import type { SectionMemberResponse } from '../../../functions/src/sections';

const storage = vi.hoisted(() => ({
  authority: vi.fn(), section: vi.fn(), groups: vi.fn(), status: vi.fn(), members: vi.fn(), users: vi.fn(),
  ensureRate: vi.fn(), consumeRate: vi.fn(), authUsers: vi.fn(),
  info: vi.fn(), warn: vi.fn(), error: vi.fn(),
}));
vi.mock('@dataconnect/admin-generated', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  serviceGetSectionById: storage.section,
  serviceGetUserAccessGroupsById: storage.groups,
  getUserMembershipStatus: storage.status,
  getSectionMembers: storage.members,
  serviceListUsers: storage.users,
  ensureCallableRateLimitBucket: storage.ensureRate,
  consumeCallableRateLimit: storage.consumeRate,
}));
vi.mock('firebase-admin', () => ({ auth: () => ({ getUsers: storage.authUsers }) }));
vi.mock('firebase-functions/logger', () => ({ info: storage.info, warn: storage.warn, error: storage.error }));
vi.mock('../../../functions/src/securityRepository', () => ({ getUserSecurityState: storage.authority }));

type Path = 'bundle' | 'refresh';
interface Person {
  id: string; firstName: string; lastName: string; membershipStatus: string;
  rank: string | null; email: string; mobileNumber?: string | null;
  shareContactInfo?: boolean | null; profileReviewedAt?: string | null;
}
const paths: Path[] = ['bundle', 'refresh'];
const sectionId = 'aaaaaaaa-1111-4111-8111-111111111111';
const accessGroup = 'bbbbbbbb-2222-4222-8222-222222222222';
let handlers: typeof import('../../../functions/src/sections');
let observed: string[];
const forbiddenFetch = vi.fn(() => { throw new Error('network-disabled'); });
const forbiddenHttp = vi.spyOn(http, 'request').mockImplementation(() => { throw new Error('network-disabled'); });
const forbiddenHttps = vi.spyOn(https, 'request').mockImplementation(() => { throw new Error('network-disabled'); });
const forbiddenHttpGet = vi.spyOn(http, 'get').mockImplementation(() => { throw new Error('network-disabled'); });
const forbiddenHttpsGet = vi.spyOn(https, 'get').mockImplementation(() => { throw new Error('network-disabled'); });
const flush = async () => { for (let n = 0; n < 30; n++) await Promise.resolve(); };
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
function person(n: number, overrides: Partial<Person> = {}): Person {
  return { id: `invented-member-${n}`, firstName: 'Invented', lastName: `Person ${n}`,
    membershipStatus: 'REGULAR', rank: null, email: `invented-${n}@example.invalid`,
    mobileNumber: '+447700900123', shareContactInfo: true, profileReviewedAt: new Date().toISOString(), ...overrides };
}
const population = (count: number) => Array.from({ length: count }, (_, n) => person(n));
const section = () => ({ id: sectionId, name: 'Invented measurement directory', type: 'MEMBERS', description: null,
  isOpenForRegistration: false, allowedUserGroups: null,
  purposeLinks: [{ purposes: ['ACCESS'], userGroup: { id: accessGroup, name: 'Access', membershipStatuses: null, subscribable: false } }] });
const memberResult = (rows: Person[], statuses: string[] = [], extraRows: Person[] = []) => ({ data: { section: {
  ...section(), purposeLinks: [
    { purposes: ['MEMBER'], userGroup: { id: 'members', membershipStatuses: statuses, users: rows.map(user => ({ user })) } },
    ...(extraRows.length ? [{ purposes: ['MEMBER'], userGroup: { id: 'other-members', membershipStatuses: [], users: extraRows.map(user => ({ user })) } }] : []),
  ],
} } });
function responseRows(path: Path, response: unknown): SectionMemberResponse[] {
  if (path === 'refresh') return (response as { members: SectionMemberResponse[] }).members;
  const content = (response as { content?: { kind: string; status: string; members?: SectionMemberResponse[] } }).content;
  expect(content).toMatchObject({ kind: 'MEMBERS', status: 'ready' });
  return content!.members!;
}
function call(path: Path, token: Record<string, unknown> = {}) {
  const request = { auth: { uid: 'invented-caller', token: { enabled: true, securityVersion: 1, admin: false, ...token } },
    data: { sectionId, ...(path === 'bundle' ? { content: 'SECTION' } : {}) } };
  return path === 'bundle' ? handlers.getSectionForUser.run(request as never) : handlers.getSectionMembersMerged.run(request as never);
}
function setPopulation(rows: Person[], statuses: string[] = [], inherited: Person[] = [], extraRows: Person[] = []) {
  storage.members.mockImplementation(async () => { observed.push('members'); return memberResult(rows, statuses, extraRows); });
  storage.users.mockImplementation(async () => { observed.push('listUsers'); return { data: { users: inherited } }; });
}
beforeAll(async () => {
  vi.stubGlobal('fetch', forbiddenFetch);
  handlers = await import('../../../functions/src/sections');
});
beforeEach(() => {
  vi.clearAllMocks(); observed = [];
  for (const fn of [storage.authority, storage.section, storage.groups, storage.status, storage.members, storage.users,
    storage.ensureRate, storage.consumeRate, storage.authUsers]) fn.mockReset();
  storage.authority.mockImplementation(async ({ userId }: { userId: string }) => { observed.push('authority'); return { data: { userSecurityState: {
    userId, securityVersion: 1, membershipStatus: 'REGULAR', accessReady: true, adminReady: false,
    syncStatus: 'READY', user: { membershipStatus: 'REGULAR' },
  } } }; });
  storage.section.mockImplementation(async () => { observed.push('section'); return { data: { section: section() } }; });
  storage.groups.mockImplementation(async () => { observed.push('groups'); return { data: { user: { userGroups: [{ userGroup: { id: accessGroup } }] } } }; });
  storage.status.mockImplementation(async () => { observed.push('status'); return { data: { user: { membershipStatus: 'REGULAR' } } }; });
  storage.ensureRate.mockImplementation(async () => { observed.push('rate.ensure'); return { data: {} }; });
  storage.consumeRate.mockImplementation(async () => { observed.push('rate.consume'); return { data: {} }; });
  storage.authUsers.mockImplementation(async (ids: { uid: string }[]) => { observed.push(`auth:${ids.length}`); return {
    users: ids.map(({ uid }) => ({ uid, emailVerified: true })), notFound: [],
  }; });
  setPopulation([person(1)]);
});
afterEach(() => {
  for (const spy of [forbiddenFetch, forbiddenHttp, forbiddenHttps, forbiddenHttpGet, forbiddenHttpsGet]) expect(spy).not.toHaveBeenCalled();
});
afterAll(() => { vi.unstubAllGlobals(); for (const spy of [forbiddenHttp, forbiddenHttps, forbiddenHttpGet, forbiddenHttpsGet]) spy.mockRestore(); });

describe('measurement-only real callable dependency probes', () => {
  it('retains the installed Functions SDK callable wrappers', () => {
    for (const callable of [handlers.getSectionForUser, handlers.getSectionMembersMerged]) {
      expect(callable.__endpoint.platform).toBe('gcfv2');
      expect(callable.__endpoint.region).toEqual(['europe-west2']);
      expect(callable.__endpoint.callableTrigger).toBeDefined();
      expect(typeof callable.run).toBe('function');
    }
  });

  it.each(paths)('records %s orchestration without using duration as a latency result', async path => {
    const gate = deferred<{ data: { section: ReturnType<typeof section> } }>();
    storage.section.mockImplementation(() => { observed.push('section'); return gate.promise; });
    const pending = call(path);
    await flush();
    expect(observed).toEqual(path === 'bundle' ? ['authority', 'section', 'groups', 'status']
      : ['authority', 'rate.ensure', 'rate.consume', 'section', 'members', 'groups', 'status']);
    expect(storage.authUsers).not.toHaveBeenCalled();
    gate.resolve({ data: { section: section() } });
    expect(responseRows(path, await pending)).toHaveLength(1);
    expect(observed).toEqual(path === 'bundle'
      ? ['authority', 'section', 'groups', 'status', 'rate.ensure', 'rate.consume', 'members', 'auth:1']
      : ['authority', 'rate.ensure', 'rate.consume', 'section', 'members', 'groups', 'status', 'auth:1']);
    expect(storage.authority).toHaveBeenCalledTimes(1);
    expect(storage.section).toHaveBeenCalledTimes(1);
    expect(storage.groups).toHaveBeenCalledTimes(1);
    expect(storage.status).toHaveBeenCalledTimes(1);
    expect(storage.members).toHaveBeenCalledTimes(1);
    expect(storage.users).not.toHaveBeenCalled();
    expect(storage.ensureRate).toHaveBeenCalledTimes(1);
    expect(storage.consumeRate).toHaveBeenCalledTimes(1);
  });

  describe.each(paths)('%s population', path => {
    it.each([99, 100, 101, 200, 201, 301, 401])('verifies %i unique candidates in batches of at most100 with at most three in flight', async count => {
      const rows = population(count), batchSizes = Array.from({ length: Math.ceil(count / 100) }, (_, index) => Math.min(100, count - index * 100));
      const gates = batchSizes.map(() => deferred<void>());
      let inFlight = 0, maximumInFlight = 0;
      setPopulation(rows);
      storage.authUsers.mockImplementation(async (ids: { uid: string }[]) => {
        const index = storage.authUsers.mock.calls.length - 1;
        inFlight++; maximumInFlight = Math.max(maximumInFlight, inFlight);
        await gates[index].promise;
        inFlight--;
        return { users: [...ids].reverse().map(({ uid }) => ({ uid, emailVerified: true })), notFound: [] };
      });
      const pending = call(path);
      let settled = false;
      const completed = pending.then(value => { settled = true; return { value, error: null }; }, error => { settled = true; return { value: null, error }; });
      try {
        await flush();
        expect(storage.authUsers).toHaveBeenCalledTimes(Math.min(3, batchSizes.length));
        expect(inFlight).toBe(Math.min(3, batchSizes.length));
        // Keep the oldest request open while later slots independently replenish.
        for (let index = 1; index < batchSizes.length; index++) {
          expect(storage.authUsers.mock.calls[index][0]).toEqual(rows.slice(index * 100, (index + 1) * 100).map(({ id }) => ({ uid: id })));
          gates[index].resolve(); await flush();
          expect(storage.authUsers).toHaveBeenCalledTimes(Math.min(3 + index, batchSizes.length));
          expect(settled).toBe(false);
        }
        expect(inFlight).toBe(1);
        gates[0].resolve();
        const returned = responseRows(path, await pending);
        expect(returned).toHaveLength(count);
        expect(returned.map(row => row.id)).toEqual(rows.map(row => row.id));
        expect(maximumInFlight).toBe(Math.min(3, batchSizes.length));
        expect(inFlight).toBe(0);
        expect(storage.authUsers.mock.calls.map(([ids]) => ids.length)).toEqual(batchSizes);
        expect(storage.authUsers.mock.calls.flatMap(([ids]) => ids.map(({ uid }: { uid: string }) => uid))).toEqual(rows.map(row => row.id));
      } finally {
        gates.forEach(gate => gate.resolve());
        await completed;
      }
    });

    it('stops queued batches and drains in-flight Auth work before returning a failure', async () => {
      setPopulation(population(501));
      const first = deferred<{ users: { uid: string; emailVerified: boolean }[] }>();
      const second = deferred<{ users: { uid: string; emailVerified: boolean }[] }>();
      const third = deferred<{ users: { uid: string; emailVerified: boolean }[] }>();
      let settled = false;
      storage.authUsers.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise).mockImplementationOnce(() => third.promise);
      const pending = call(path);
      const completed = pending.then(value => { settled = true; return { value, error: null }; }, error => { settled = true; return { value: null, error }; });
      try {
        await flush(); expect(storage.authUsers).toHaveBeenCalledTimes(3);
        first.reject(new Error('Invented first Auth failure')); await flush();
        expect(storage.authUsers).toHaveBeenCalledTimes(3); expect(settled).toBe(false);
        second.resolve({ users: [] }); await flush();
        expect(storage.authUsers).toHaveBeenCalledTimes(3); expect(settled).toBe(false);
        third.resolve({ users: [] });
        const outcome = await completed;
        if (path === 'bundle') {
          expect(outcome.value).toMatchObject({ hasAccess: true, content: { kind: 'MEMBERS', status: 'error' } });
          expect(outcome.value).not.toHaveProperty('content.members');
        } else expect(outcome.error).toMatchObject({ code: 'internal', message: 'Internal server error' });
        expect(storage.authUsers).toHaveBeenCalledTimes(3);
      } finally {
        first.resolve({ users: [] }); second.resolve({ users: [] }); third.resolve({ users: [] }); await completed;
      }
    });

    it('verifies the full candidate population again on a later request without reusing positive results', async () => {
      const input = population(201); setPopulation(input);
      expect(responseRows(path, await call(path))).toHaveLength(201);
      storage.authUsers.mockClear().mockImplementation(async (ids: { uid: string }[]) => ({
        users: ids.map(({ uid }) => ({ uid, emailVerified: false })), notFound: [],
      }));
      expect(responseRows(path, await call(path))).toEqual([]);
      expect(storage.authUsers.mock.calls.map(([ids]) => ids.length)).toEqual([100, 100, 1]);
      expect(storage.authUsers.mock.calls.flatMap(([ids]) => ids.map(({ uid }: { uid: string }) => uid))).toEqual(input.map(row => row.id));
    });

    it('deduplicates explicit groups/status inheritance before verifying Auth and preserves explicit membership', async () => {
      const first = person(1), inherited = person(2), explicitOtherStatus = person(4, { membershipStatus: 'RETIRED' });
      setPopulation([first, explicitOtherStatus], ['REGULAR'], [person(1, { firstName: 'Ignored duplicate' }), inherited,
        person(3, { membershipStatus: 'RETIRED' })], [first]);
      const rows = responseRows(path, await call(path));
      expect(rows.map(row => row.id)).toEqual([first.id, explicitOtherStatus.id, inherited.id]);
      expect(rows[0].firstName).toBe(first.firstName);
      expect(storage.users).toHaveBeenCalledTimes(1);
      expect(storage.authUsers).toHaveBeenCalledExactlyOnceWith(rows.map(row => ({ uid: row.id })));
    });

    it('excludes missing and unverified Auth records from the returned directory', async () => {
      setPopulation(population(3));
      storage.authUsers.mockResolvedValue({ users: [{ uid: person(0).id, emailVerified: true }, { uid: person(1).id, emailVerified: false }],
        notFound: [{ uid: person(2).id }] });
      const rows = responseRows(path, await call(path));
      expect(rows.map(row => row.id)).toEqual([person(0).id]);
      expect(storage.authUsers.mock.calls[0][0]).toHaveLength(3);
    });

    it('withholds private, stale-review and missing-review contacts before returning the DTO', async () => {
      const input = [person(0), person(1, { shareContactInfo: false }), person(2, { profileReviewedAt: '2000-01-01T00:00:00.000Z' }),
        person(3, { profileReviewedAt: null }), person(4, { mobileNumber: undefined })];
      setPopulation(input);
      const rows = responseRows(path, await call(path));
      expect(rows[0]).toMatchObject({ sharesContactInfo: true, email: input[0].email, mobileNumber: input[0].mobileNumber });
      for (const index of [1, 2, 3]) expect(rows[index]).toMatchObject({ sharesContactInfo: false, email: null, mobileNumber: null });
      expect(rows[4]).toMatchObject({ sharesContactInfo: true, mobileNumber: null });
      for (const row of rows) expect(Object.keys(row).sort()).toEqual(['id', 'firstName', 'lastName', 'membershipStatus', 'rank', 'sharesContactInfo', 'email', 'mobileNumber'].sort());
      expect(JSON.stringify(rows)).not.toContain('profileReviewedAt');
    });

    it('fails closed after a later Auth batch fails, returning no partial directory', async () => {
      setPopulation(population(101));
      storage.authUsers.mockImplementationOnce(async (ids: { uid: string }[]) => ({ users: ids.map(({ uid }) => ({ uid, emailVerified: true })) }))
        .mockRejectedValueOnce(new Error('invented transport failure'));
      if (path === 'bundle') expect(await call(path)).toMatchObject({ hasAccess: true, content: { kind: 'MEMBERS', status: 'error' } });
      else await expect(call(path)).rejects.toMatchObject({ code: 'internal', message: 'Internal server error' });
      expect(storage.authUsers).toHaveBeenCalledTimes(2);
    });

    it.each(['explicit', 'inherited'] as const)('accepts4999 rows but rejects the5000 sentinel in an individual %s source', async source => {
      for (const count of [4999, 5000]) {
        storage.authUsers.mockClear(); storage.users.mockClear();
        if (source === 'explicit') setPopulation(population(count));
        else setPopulation([], ['REGULAR'], population(count));
        if (count === 4999) {
          expect(responseRows(path, await call(path))).toHaveLength(count);
          expect(storage.authUsers).toHaveBeenCalledTimes(50);
          expect(storage.authUsers.mock.calls.at(-1)![0]).toHaveLength(99);
        } else {
          if (path === 'bundle') expect(await call(path)).toMatchObject({ hasAccess: true, content: { kind: 'MEMBERS', status: 'error' } });
          else await expect(call(path)).rejects.toMatchObject({ code: 'resource-exhausted' });
          expect(storage.authUsers).not.toHaveBeenCalled();
        }
        expect(storage.users).toHaveBeenCalledTimes(source === 'explicit' ? 0 : 1);
      }
    });

    it('does not return or Auth-verify a roster for an unauthorized caller', async () => {
      storage.groups.mockResolvedValue({ data: { user: { userGroups: [] } } });
      if (path === 'bundle') expect(await call(path)).toEqual({ section: null, hasAccess: false, canModerate: false });
      else await expect(call(path)).rejects.toMatchObject({ code: 'permission-denied' });
      expect(storage.authUsers).not.toHaveBeenCalled();
      expect(storage.users).not.toHaveBeenCalled();
    });
  });
});
