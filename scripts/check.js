// `npm run check`: run by the CI before every deploy, and useful locally before a push.
// 1. syntax of every JS file  2. no URL that ignores BASE_PATH  3. assets exist
// 4. boots the server on an empty database and exercises the API
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const list = d => fs.readdirSync(path.join(root, d)).map(f => path.join(d, f));
const problems = [];

const frontend = list('public').filter(f => /\.(js|html)$/.test(f));
for (const f of ['server.js', ...list('scripts'), ...frontend].filter(f => f.endsWith('.js'))) {
    const r = spawnSync(process.execPath, ['--check', path.join(root, f)], { encoding: 'utf8' });
    if (r.status !== 0) problems.push(`${f}: syntax error\n${r.stderr.trim()}`);
}
for (const f of frontend) {
    read(f).split('\n').forEach((line, i) => {
        if (/fetch\(\s*['"`]\/|(?:src|href)=["']\/(?!\/)/.test(line)) problems.push(`${f}:${i + 1}: absolute URL, prefix it with window.BASE_PATH`);
        for (const [asset] of line.matchAll(/\bassets\/[\w./-]+\.\w+/g)) {
            if (!fs.existsSync(path.join(root, asset))) problems.push(`${f}:${i + 1}: missing file ${asset}`);
        }
    });
}

async function smokeTest() {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cadastre-check-')); // the database is created in the cwd
    const port = 20000 + Math.floor(Math.random() * 20000);
    const base = `http://127.0.0.1:${port}`;
    let log = '';
    const server = spawn(process.execPath, [path.join(root, 'server.js')], {
        cwd, env: { ...process.env, PORT: port, SECRET_KEY: 'check', DEFAULT_ADMIN_PASSWORD: 'check' }
    });
    server.stdout.on('data', d => log += d);
    server.stderr.on('data', d => log += d);
    const json = (url, options = {}) => fetch(base + url, { ...options, headers: { 'Content-Type': 'application/json', ...options.headers } });
    const expect = async (what, status, response) => {
        if ((await response).status !== status) problems.push(`${what}: HTTP ${(await response).status}, expected ${status}`);
        return response;
    };
    try {
        let login;
        for (let i = 0; i < 50 && login?.status !== 200; i++) { // the admin account is created asynchronously
            await new Promise(r => setTimeout(r, 200));
            login = await json('/api/login', { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'check' }) }).catch(() => null);
        }
        if (login?.status !== 200) throw new Error('the server did not start or admin cannot log in');
        const auth = { Authorization: 'Bearer ' + (await login.json()).token };
        await expect('GET /', 200, json('/'));
        await expect('GET /api/lines', 200, json('/api/lines', { headers: auth }));
        await expect('GET /api/surfaces', 200, json('/api/surfaces', { headers: auth }));
        await expect('GET /api/lieux', 200, json('/api/lieux', { headers: auth }));
        for (const url of ['/api/lines', '/api/lines/changes', '/api/surfaces', '/api/surfaces/changes', '/api/lieux', '/api/notes/x',
            '/api/public-note/x', '/api/comments/line:1', '/api/ratings/x', '/api/users']) await expect(`GET ${url} without login`, 401, json(url));
        await expect('GET /api/health', 200, json('/api/health'));
        await expect('GET /api/me with a token', 200, json('/api/me', { headers: auth }));
        await expect('GET /api/me with a bad token', 401, json('/api/me', { headers: { Authorization: 'Bearer nope' } }));
        await expect('POST a note', 200, json('/api/notes/check', { method: 'POST', headers: auth, body: JSON.stringify({ content: 'hello', type: 'private' }) }));
        const notes = await (await json('/api/notes/check', { headers: auth })).json();
        if (notes.length !== 1 || notes[0].content !== 'hello') problems.push('the note that was posted does not come back');
    } catch (e) {
        problems.push(`smoke test: ${e.message}\n${log}`);
    } finally {
        server.kill();
        fs.rmSync(cwd, { recursive: true, force: true });
    }
}

smokeTest().then(() => {
    if (problems.length) {
        console.error(problems.join('\n'));
        process.exit(1);
    }
    console.log('All checks passed');
});
