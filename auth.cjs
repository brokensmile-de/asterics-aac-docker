'use strict';

const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const express = require('express');
const { CouchAuth } = require('@klues/couch-auth');

const couch = new URL(process.env.COUCHDB_URL || 'http://couchdb:5984');
const origin = new URL(process.env.APP_ORIGIN);
const admin = process.env.COUCHDB_USER;
const password = process.env.COUCHDB_PASSWORD;
const accountsDb = 'asterics-accounts';
const gridsDb = 'asterics-grid-data';
const usernamePattern = /^[a-z0-9][a-z0-9_-]{2,15}$/;
const personalDatabase = /^asterics-grid-data\$[a-f0-9]{32}$/;
const databaseEndpoints = new Set(['_all_docs', '_bulk_docs', '_bulk_get', '_changes', '_revs_diff']);
const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'DELETE']);

if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/' || !admin || !password) {
    throw new Error('APP_ORIGIN must be an HTTPS origin and CouchDB credentials must be set.');
}

const adminHeaders = { authorization: 'Basic ' + Buffer.from(admin + ':' + password).toString('base64') };

async function initializeDatabases() {
    for (const name of ['_users', '_replicator', '_global_changes', accountsDb]) {
        const response = await fetch(new URL('/' + name, couch), {
            method: 'PUT',
            headers: adminHeaders,
            signal: AbortSignal.timeout(5000)
        });
        await response.body?.cancel();
        if (!response.ok && response.status !== 412) {
            throw new Error('CouchDB initialization failed with HTTP ' + response.status);
        }
    }
}

function proxyDatabase(req, res) {
    const [path] = req.originalUrl.split('?', 1);
    const query = req.originalUrl.slice(path.length);
    let segments;
    try {
        segments = path.slice('/db/'.length).replace(/\/$/, '').split('/').map(decodeURIComponent);
    } catch {
        return res.sendStatus(400);
    }

    const [database, endpoint, ...rest] = segments;
    const documentId = endpoint && !endpoint.startsWith('_');
    const localDocument = endpoint === '_local' && rest.length === 1;
    const protocolEndpoint = databaseEndpoints.has(endpoint) && rest.length === 0;
    if (!personalDatabase.test(database) ||
        segments.some(segment => !segment || segment === '.' || segment === '..' || /[\x00-\x1f\x7f/\\%]/.test(segment)) ||
        !(documentId || localDocument || protocolEndpoint || !endpoint)) {
        return res.sendStatus(404);
    }

    if (!methods.has(req.method) || (!endpoint && !['GET', 'HEAD', 'POST'].includes(req.method))) {
        return res.sendStatus(405);
    }

    const authorization = req.get('Authorization') || '';
    const basic = /^Basic ([a-z0-9+/]+={0,2})$/i.exec(authorization);
    const sessionUser = basic && Buffer.from(basic[1], 'base64').toString().split(':', 1)[0];
    if (!sessionUser || sessionUser === admin || !/^[a-z0-9][a-z0-9_-]{21}$/i.test(sessionUser)) {
        return res.sendStatus(401);
    }

    // Rebuild the validated path and forward only the client's own CouchDB credentials.
    const headers = { authorization };
    for (const name of ['accept', 'content-type', 'content-length', 'if-match', 'if-none-match', 'range']) {
        if (req.headers[name]) headers[name] = req.headers[name];
    }
    const upstream = http.request(couch, {
        method: req.method,
        path: '/' + segments.map(encodeURIComponent).join('/') + query,
        headers
    }, response => {
        res.status(response.statusCode);
        for (const name of ['content-type', 'content-length', 'content-range', 'etag']) {
            if (response.headers[name]) res.set(name, response.headers[name]);
        }
        response.on('error', () => res.destroy());
        response.pipe(res);
    });
    upstream.setTimeout(75_000, () => upstream.destroy());
    upstream.on('error', () => {
        if (res.headersSent) res.destroy();
        else res.sendStatus(502);
    });
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
}

async function main() {
    // Compose restarts this process if the database is unavailable at startup.
    await initializeDatabases();
    const auth = new CouchAuth({
        dbServer: {
            protocol: couch.protocol + '//',
            host: couch.host,
            user: admin,
            password,
            publicURL: origin.origin + '/db/',
            userDB: accountsDb,
            couchAuthDB: '_users'
        },
        local: {
            emailUsername: false,
            emailLogin: false,
            usernameLogin: true,
            requireEmailConfirm: false,
            sendConfirmEmail: false,
            sendPasswordChangedEmail: false
        },
        testMode: { noEmail: true },
        security: {
            loginOnRegistration: true,
            disabledRoutes: ['forgot-username', 'forgot-password', 'password-reset', 'change-email',
                'validate-email', 'unlink', 'confirm-email']
        },
        userDBs: {
            defaultDBs: { private: [gridsDb] },
            defaultSecurityRoles: { members: ['asterics-private-database'] }
        }
    });
    // Couch Auth seeds its design views asynchronously.
    for (let attempt = 0; ; attempt++) {
        const response = await fetch(new URL('/' + accountsDb + '/_design/auth/_view/key?limit=0', couch), {
            headers: adminHeaders,
            signal: AbortSignal.timeout(5000)
        });
        await response.body?.cancel();
        if (response.ok) break;
        if (attempt === 19) throw new Error('Couch Auth design views are unavailable.');
        await delay(500);
    }

    const app = express();
    app.disable('x-powered-by');
    app.use((req, res, next) => {
        res.set('Cache-Control', 'no-store');
        if (req.get('Origin') && req.get('Origin') !== origin.origin) return res.sendStatus(403);
        next();
    });
    app.get('/ready', (_req, res) => res.sendStatus(204));
    app.all('/db/*', proxyDatabase);
    app.use('/auth', express.json({ limit: '16kb' }));
    app.post('/auth/register', (req, res, next) => {
        if (!usernamePattern.test(req.body?.username ?? '')) {
            return res.status(400).json({ error: 'Invalid username' });
        }
        req.body.email = randomUUID() + '@accounts.invalid';
        next();
    });
    app.get('/user/validate-username/:username', async (req, res, next) => {
        try {
            const name = req.params.username;
            res.json(usernamePattern.test(name) && !(await auth.validateUsername(name)));
        } catch (error) {
            next(error);
        }
    });
    app.use('/auth', auth.router);
    app.use((_error, _req, res, _next) => {
        res.status(503).json({ error: 'Account service is temporarily unavailable' });
    });
    app.listen(3000, process.env.AUTH_LISTEN_HOST || '0.0.0.0');
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
