// Mistakes that show without running anything
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const list = folder => fs.readdirSync(path.join(root, folder)).map(f => `${folder}/${f}`);
const frontend = list('public').filter(f => /\.(js|html|css)$/.test(f)), pages = frontend.filter(f => !f.endsWith('.css'));
const lines = files => files.flatMap(file => read(file).split('\n').map((line, i) => ({ line, where: `${file}:${i + 1}` })));

test('every script has a valid syntax', () => {
    for (const file of ['server.js', 'db.js', 'project-data.js', ...frontend.filter(f => f.endsWith('.js'))]) {
        const { status, stderr } = file.startsWith('public') // ES modules
            ? spawnSync(process.execPath, ['--input-type=module', '--check'], { encoding: 'utf8', input: read(file) })
            : spawnSync(process.execPath, ['--check', path.join(root, file)], { encoding: 'utf8' });
        assert.equal(status, 0, `${file}\n${stderr}`);
    }
});

test('no absolute URL: the site doesn’t know the prefix it is served under', () => {
    const wrong = lines(pages).filter(({ line }) => /fetch\(\s*['"`]\/|(?:src|href)=["']\/(?!\/)/.test(line) && !/apiFetch\(/.test(line));
    assert.deepEqual(wrong.map(l => l.where), [], 'use api() or a relative link');
});

test('every file that is imported or linked exists', () => {
    for (const { line, where } of lines(pages)) {
        for (const [, module, link] of line.matchAll(/(?:from |import\()'\.\/([^']+)'|(?:src|href)="([\w./-]+\.(?:js|css))"/g)) {
            assert.ok(fs.existsSync(path.join(root, 'public', module || link)), `${where}: missing file ${module || link}`);
        }
        for (const [asset] of line.matchAll(/\bassets\/[\w./-]+\.\w+/g)) assert.ok(fs.existsSync(path.join(root, asset)), `${where}: missing file ${asset}`);
    }
});

test('the pages announce every script they will import, so that they are loaded all at once', () => {
    const imports = file => file.startsWith('vendor/') ? [] : [...read('public/' + file).matchAll(/^import .*? from '\.\/([^']+)'/gm)].map(m => m[1]);
    for (const [page, entry] of [['map.html', 'map.js'], ['home.html', 'home.js']]) {
        const needed = new Set([entry]);
        for (const file of needed) imports(file).forEach(f => needed.add(f)); // grows meanwhile
        needed.delete(entry);
        assert.deepEqual([...read('public/' + page).matchAll(/rel="modulepreload" href="([^"]+)"/g)].map(m => m[1]).sort(), [...needed].sort(), page);
    }
});

test('nothing that the Content-Security-Policy blocks', () => {
    const policy = /'Content-Security-Policy': "([^"]+)"/.exec(read('server.js'))[1];
    const allowed = host => policy.includes('https://' + host) || policy.includes('https://*.' + host.split('.').slice(1).join('.'));
    for (const { line, where } of lines(frontend)) {
        assert.doesNotMatch(line, /<[a-z][^>]*\son[a-z]+=/i, `${where}: inline handler`);
        for (const [, host] of line.matchAll(/https?:\/\/([\w.-]+)/g)) {
            if (host !== 'schemas.openxmlformats.org') assert.ok(allowed(host), `${where}: ${host} is not in the policy`); // that one is only a name inside Excel files
        }
    }
    for (const page of pages.filter(f => f.endsWith('.html'))) assert.doesNotMatch(read(page), /<script(?![^>]*\ssrc=)/, `${page}: inline script`);
});

test('no native alert(), confirm() or prompt()', () => {
    assert.deepEqual(lines(pages).filter(({ line }) => /(?<![\w.])(?:window\.)?(?:alert|confirm|prompt)\(/.test(line)).map(l => l.where), [], 'use ask() or toast()');
});
