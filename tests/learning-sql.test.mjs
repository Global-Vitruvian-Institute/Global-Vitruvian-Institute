import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

// A disposable local PostgreSQL cluster, never the deployment or a user's DB.
// Skip honestly on machines without server binaries (or when running as root).
test('SQL learning RPC authorization, RLS, invariants and timeout-safe import', async t => {
  if (process.getuid?.() === 0 || spawnSync('initdb', ['--version']).status !== 0) {
    t.skip('Requires local PostgreSQL server binaries and a non-root user'); return;
  }
  const dir = await mkdtemp(join(tmpdir(), 'gvi-learning-sql-'));
  const data = join(dir, 'data');
  const run = (cmd, args) => {
    const result = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30000 });
    assert.equal(result.status, 0, `${cmd}: ${result.error ?? ''}\n${result.stdout}\n${result.stderr}`);
    return result.stdout;
  };
  let started = false;
  try {
    run('initdb', ['-D', data, '-A', 'trust', '--no-locale']);
    run('pg_ctl', ['-D', data, '-l', join(dir, 'server.log'), '-o', `-k ${dir} -p 55483 -c listen_addresses=''`, '-w', 'start']);
    started = true;
    const output = run('psql', ['-h', dir, '-p', '55483', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-f', resolve('tests/learning-sql-regression.sql')]);
    assert.match(output, /learning SQL regressions passed/);
    const psqlArgs = ['-h', dir, '-p', '55483', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-At'];
    const auth = "set role authenticated; select set_config('test.uid','00000000-0000-0000-0000-000000000003',false);";
    const id = run('psql', [...psqlArgs, '-c', `${auth} select public.learning_create_instance('test-public',p_state=>'active')->>'id';`]).trim().split('\n').at(-1);
    assert.match(id, /^[a-f0-9-]{36}$/);
    const complete = () => new Promise((resolve, reject) => {
      const child = spawn('psql', [...psqlArgs, '-c', `${auth} select public.learning_complete_instance('${id}','self-report');`]);
      let stderr = '';
      child.stdout.resume();
      child.stderr.on('data', data => { stderr += data; });
      child.on('error', reject);
      child.on('close', code => resolve({ code, stderr }));
    });
    const races = await Promise.all([complete(), complete()]);
    assert.equal(races.filter(r => r.code === 0).length, 1, JSON.stringify(races));
    assert.match(races.find(r => r.code !== 0).stderr, /Already completed/);
    assert.equal(run('psql', [...psqlArgs, '-c', `select count(*) from public.learning_participations where instance_id='${id}';`]).trim(), '1');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
    await rm(dir, { recursive: true, force: true });
  }
});
