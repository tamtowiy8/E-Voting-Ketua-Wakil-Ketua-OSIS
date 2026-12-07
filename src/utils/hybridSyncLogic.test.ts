import test from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseState, SchoolAccount } from '../types/evoting.ts';
import { SEED_DATABASE } from '../data/seedData.ts';
import {
  isHybridServerFallback,
  mergeHybridDeltaIntoDb,
  mergeSchoolsDelta,
  shouldPullFromSignal,
} from './hybridSyncLogic.ts';

test('shouldPullFromSignal ignores own updates, pending writes, and stale timestamps', () => {
  assert.equal(
    shouldPullFromSignal({
      incomingUpdatedBy: 'dev_local',
      localSessionId: 'dev_local',
      incomingLastUpdatedMs: 2000,
      lastPulledSignalMs: 1000,
      hasPendingWrites: false,
    }),
    false
  );

  assert.equal(
    shouldPullFromSignal({
      incomingUpdatedBy: 'dev_remote',
      localSessionId: 'dev_local',
      incomingLastUpdatedMs: 2000,
      lastPulledSignalMs: 1000,
      hasPendingWrites: true,
    }),
    false
  );

  assert.equal(
    shouldPullFromSignal({
      incomingUpdatedBy: 'dev_remote',
      localSessionId: 'dev_local',
      incomingLastUpdatedMs: 1000,
      lastPulledSignalMs: 1000,
      hasPendingWrites: false,
    }),
    false
  );

  assert.equal(
    shouldPullFromSignal({
      incomingUpdatedBy: 'dev_remote',
      localSessionId: 'dev_local',
      incomingLastUpdatedMs: 2500,
      lastPulledSignalMs: 1000,
      hasPendingWrites: false,
    }),
    true
  );
});

test('mergeHybridDeltaIntoDb merges incremental voters, candidates, deletions, and schoolResetAt', () => {
  const baseDb: DatabaseState = {
    ...SEED_DATABASE,
    schoolId: 'osis_main',
    voters: SEED_DATABASE.voters.slice(0, 3),
    candidates: SEED_DATABASE.candidates.map((c, idx) => ({ ...c, votes: idx === 0 ? 5 : 2 })),
    lastUpdated: 1000,
  };

  // Incremental update: voter[0] voted, voter[1] deleted, new voter added, candidate[0] votes updated
  const votedVoter = { ...baseDb.voters[0], hasVoted: true, votedCandidateId: baseDb.candidates[0].id };
  const addedVoter = {
    id: 'vtr_new_99',
    nis: '999888',
    name: 'Siswa Baru',
    kelas: 'X IPA 1',
    grade: 'X' as const,
    token: '123456',
    hasVoted: false,
  };

  const merged = mergeHybridDeltaIntoDb(baseDb, {
    schoolId: 'osis_main',
    syncTimestamp: new Date(5000).toISOString(),
    voters: [votedVoter, addedVoter],
    deletedVoterIds: [baseDb.voters[1].id],
    candidates: [{ ...baseDb.candidates[0], votes: 6 }],
    auditLogs: [
      {
        id: 'log_remote_1',
        timestamp: '2099-01-01T00:00:00.000Z',
        actorName: 'Panitia',
        actorRole: 'ADMIN',
        action: 'ADD_VOTER',
        detail: 'Tambah DPT baru',
      },
    ],
  });

  assert.equal(merged.voters.length, 3);
  assert.ok(merged.voters.some((v) => v.id === addedVoter.id));
  assert.ok(!merged.voters.some((v) => v.id === baseDb.voters[1].id));
  assert.equal(merged.voters.find((v) => v.id === votedVoter.id)?.hasVoted, true);
  assert.equal(merged.candidates[0].votes, 6);
  assert.equal(merged.auditLogs[0].id, 'log_remote_1');

  // Remote school reset clears remaining votes and resets voter flags cleanly
  const afterReset = mergeHybridDeltaIntoDb(merged, {
    schoolId: 'osis_main',
    syncTimestamp: new Date(9000).toISOString(),
    schoolResetAt: 9000,
  });

  assert.ok(afterReset.voters.every((v) => !v.hasVoted && !v.votedCandidateId));
  assert.ok(afterReset.candidates.every((c) => c.votes === 0));
});

test('mergeSchoolsDelta merges remote school updates and honors deletions including default main school', () => {
  const s1: SchoolAccount = {
    id: 'osis_main',
    schoolName: 'SMA Negeri 1 Kabun',
    npsn: '10400001',
    city: 'Rokan Hulu',
    academicYear: '2026/2027',
    electionTitle: 'OSIS',
    logoUrl: '/logo.png',
    contactPerson: 'Pembina',
    adminUsername: 'smansakabun',
    status: 'verified',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const s2: SchoolAccount = {
    ...s1,
    id: 'sma_2_kota',
    schoolName: 'SMA Negeri 2',
    adminUsername: 'sma2',
    status: 'pending',
  };

  const merged = mergeSchoolsDelta(
    [s1, s2],
    [{ ...s2, status: 'verified', updatedAt: '2026-02-01T00:00:00.000Z' }],
    ['osis_main']
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'sma_2_kota');
  assert.equal(merged[0].status, 'verified');

  const afterDeleteAll = mergeSchoolsDelta(merged, [], ['sma_2_kota']);
  assert.equal(afterDeleteAll.length, 0);
});

test('isHybridServerFallback detects unconfigured Netlify Cloud SQL responses without masking auth errors', () => {
  assert.equal(
    isHybridServerFallback(
      { ok: false, fallback: true, cloudSqlConfigured: false, code: 'CLOUD_SQL_UNCONFIGURED' },
      200
    ),
    true
  );
  assert.equal(
    isHybridServerFallback(
      {
        ok: false,
        error: 'Variabel lingkungan DB_HOST, DB_USER, dan DB_NAME belum dikonfigurasi pada server.',
      },
      503
    ),
    true
  );
  assert.equal(
    isHybridServerFallback({ ok: false, error: 'Username atau kata sandi tidak cocok.' }, 401),
    false
  );
  assert.equal(isHybridServerFallback({ ok: true, schools: [] }, 200), false);
});
