// deploy/server-deploy.sh, on a copy of the server's folder. pm2, npm and curl are replaced: a release "answers" when its file `works` says yes.
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { beforeEach, test } = require('node:test');
const { openDatabase } = require('../db');
const { ROOT, temporaryFolder } = require('./helpers/site');

let root, app, work;
const git = (folder, ...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.org', ...args], { cwd: folder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (folder, files) => { for (const [file, content] of Object.entries(files)) fs.writeFileSync(path.join(folder, file), content); };
function commit(files) { // in the developer's copy
    write(work, files);
    git(work, 'add', '-A');
    git(work, 'commit', '-qm', 'release');
    return git(work, 'rev-parse', 'HEAD');
}
function deploy(sha, command = `cadastre ${sha}`) {
    git(work, 'bundle', 'create', '--quiet', path.join(root, 'app.bundle'), 'HEAD');
    const { status, stdout, stderr } = spawnSync('bash', [path.join(ROOT, 'deploy/server-deploy.sh')], {
        input: fs.readFileSync(path.join(root, 'app.bundle')),
        env: { ...process.env, PATH: `${path.join(root, 'bin')}:${process.env.PATH}`, APPS_ROOT: root, BACKUPS: path.join(root, 'backups'), LOCKS: root, SSH_ORIGINAL_COMMAND: command }
    });
    return { status, output: `${stdout}${stderr}` };
}
const deployed = () => git(app, 'rev-parse', 'HEAD');
const called = () => fs.existsSync(path.join(root, 'calls')) ? fs.readFileSync(path.join(root, 'calls'), 'utf8').trim().split('\n') : [];

beforeEach(async () => {
    root = temporaryFolder();
    [app, work] = [path.join(root, 'cadastre'), path.join(root, 'work')];
    fs.mkdirSync(path.join(root, 'bin'));
    const programs = { pm2: `echo "pm2 $*" >> "${root}/calls"`, npm: `echo "npm $*" >> "${root}/calls"`, curl: 'grep -q yes works', sleep: ':' };
    for (const [name, script] of Object.entries(programs)) fs.writeFileSync(path.join(root, 'bin', name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    fs.mkdirSync(work);
    git(work, 'init', '-q');
    commit({ '.gitignore': 'node_modules\n.env\n*.sqlite*\n', works: 'yes', 'package.json': '{}', 'package-lock.json': '{}' });
    git(root, 'clone', '-q', work, app);
    write(app, { '.env': 'PORT=3999\nSECRET_KEY=x\n' });
    fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(app, 'node_modules'));
    await (await openDatabase(path.join(app, 'database.sqlite'))).close();
});

test('a new release: database copied, code updated, app restarted', async () => {
    const sha = commit({ 'new.js': '1' }), { status, output } = deploy(sha);
    assert.equal(status, 0, output);
    assert.deepEqual([deployed(), called()], [sha, ['pm2 restart cadastre']]);
    const [backup, ...others] = fs.readdirSync(path.join(root, 'backups'));
    assert.deepEqual(others, []);
    const copy = await openDatabase(path.join(root, 'backups', backup));
    assert.equal((await copy.get('SELECT COUNT(*) AS n FROM projects')).n, 0, 'the copy can be opened');
    await copy.close();
});
test('packages are installed only when they change, without those of the tests', () => {
    deploy(commit({ 'package-lock.json': '{ "changed": true }' }));
    assert.deepEqual(called(), ['npm ci --omit=dev --no-audit --no-fund', 'pm2 restart cadastre']);
});
test('a release that doesn’t answer is taken back', () => {
    const before = deployed(), { status, output } = deploy(commit({ works: 'no' }));
    assert.notEqual(status, 0);
    assert.match(output, /rolled back to \w{7}, which is running/);
    assert.equal(deployed(), before);
    assert.equal(called().filter(c => c === 'pm2 restart cadastre').length, 2);
});
test('files changed on the server are never overwritten', () => {
    const before = deployed();
    write(app, { works: 'yes, changed by hand' });
    const { status, output } = deploy(commit({ 'new.js': '1' }));
    assert.notEqual(status, 0);
    assert.match(output, /changed directly on the server[\s\S]*works/);
    assert.deepEqual([deployed(), fs.readFileSync(path.join(app, 'works'), 'utf8'), called()], [before, 'yes, changed by hand', []]);
});
test('only a descendant of the deployed release is accepted', () => {
    const first = deployed();
    deploy(commit({ 'new.js': '1' }));
    const second = deployed();
    git(work, 'reset', '-q', '--hard', first);
    const { status, output } = deploy(commit({ 'other.js': '1' }));
    assert.notEqual(status, 0);
    assert.match(output, /does not descend from the deployed commit/);
    assert.equal(deployed(), second);
});
test('the key of the CI can’t ask for anything else', () => {
    const sha = commit({ 'new.js': '1' }), before = deployed();
    for (const command of ['', 'cadastre', `other ${sha}`, `cadastre ${sha.slice(0, 7)}`, `cadastre ${sha} more`, `cadastre $(touch ${root}/hacked)`, `cadastre ${'0'.repeat(40)}`]) assert.notEqual(deploy(sha, command).status, 0, command);
    assert.deepEqual([deployed(), called(), fs.existsSync(path.join(root, 'hacked'))], [before, [], false]);
});
test('the last ten copies of the database are kept', () => {
    fs.mkdirSync(path.join(root, 'backups'));
    for (let i = 1; i <= 12; i++) {
        const file = path.join(root, `backups/cadastre-200001${String(i).padStart(2, '0')}-000000.sqlite`);
        fs.writeFileSync(file, '');
        fs.utimesSync(file, i, i);
    }
    assert.equal(deploy(commit({ 'new.js': '1' })).status, 0);
    const kept = fs.readdirSync(path.join(root, 'backups')).sort();
    assert.equal(kept.length, 10);
    assert.equal(kept[0], 'cadastre-20000104-000000.sqlite', 'the oldest go first');
});
