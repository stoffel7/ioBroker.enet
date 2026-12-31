'use strict';

const { describe, it } = require('mocha');
const assert = require('node:assert/strict');
const path = require('node:path');
const proxyquire = require('proxyquire').noCallThru();

/**
 * Load the adapter with simulated network transports and an in-memory state store.
 *
 * @param {string} devicetype Gateway or Server mode.
 * @param {object} [config] Overrides for the offline configuration.
 * @param {{ITEMS: object[], LISTS: object[]} | null} [project] Project returned by the gateway.
 */
async function fixture(devicetype, config = {}, project = null) {
    const requests = [];
    const commands = [];
    const states = new Map();
    const subscriptions = [];
    const lookups = [];
    const transport = protocol => ({
        request(options) {
            return {
                write(body) {
                    requests.push({ protocol, path: options.path, port: options.port, body: JSON.parse(body) });
                },
                end() {},
                on() {},
            };
        },
    });
    const gateway = {
        connect() {},
        disconnect() {},
        getProjectList(callback) {
            commands.push('project');
            if (project) {
                callback(null, project);
            } else {
                callback(new Error('offline'));
            }
        },
        getVersion(callback) {
            callback(null, { PROTOCOL: '0.03' });
        },
        setValue(channel, value) {
            commands.push(['switch', channel, value]);
        },
        setValueDim(channel, value) {
            commands.push(['dimmer', channel, value]);
        },
    };
    class Adapter {
        constructor(options) {
            this.options = options;
            this.config = { devicetype, interval: 0, ip: '', connection_type_ssl: false, ...config };
            this.log = { info() {}, debug() {}, error() {} };
        }
        subscribeStates(pattern) {
            subscriptions.push(pattern);
        }
        setState(id, val, ack) {
            states.set(id, { val, ack });
        }
        getState(id, callback) {
            callback(null, states.get(id));
        }
        async getObjectAsync() {
            return null;
        }
        getObject(id, callback) {
            lookups.push(id);
            callback(null, { common: { role: id.endsWith('.LEVEL') ? 'level.dimmer' : 'switch' } });
        }
        getForeignObject(id) {
            lookups.push(id);
        }
        setObjectNotExists() {}
    }
    const start = proxyquire('../../main', {
        '@iobroker/adapter-core': { Adapter },
        [path.resolve(__dirname, '../../lib/enet')]: { gateway: () => gateway },
        http: transport('http'),
        https: transport('https'),
    });
    const { options } = start();
    const ready = options.ready();
    if (config.stopDuringStartup) {
        options.unload(() => {});
    }
    await ready;
    return { options, states, subscriptions, commands, requests, lookups };
}

describe('Adapter lifecycle and connection modes', () => {
    it('does not start the gateway if unloaded while updating metadata', async () => {
        const { commands, subscriptions } = await fixture('Gateway', {
            ip: 'gateway.invalid',
            stopDuringStartup: true,
        });
        assert.deepEqual(commands, []);
        assert.deepEqual(subscriptions, []);
    });

    for (const mode of ['Gateway', 'Server']) {
        it(`stays offline without a configured ${mode} and clears the connection on unload`, async () => {
            const { options, subscriptions, commands, requests, states } = await fixture(mode);
            assert.deepEqual(subscriptions, ['*']);
            assert.deepEqual(commands, []);
            assert.deepEqual(requests, []);
            let completed = 0;
            options.unload(() => completed++);
            assert.equal(completed, 1);
            assert.deepEqual(states.get('info.connection'), { val: false, ack: true });
            assert.deepEqual(requests, []);
        });
    }

    it('requests the gateway project without starting a server login or issuing commands', async () => {
        const { commands, requests } = await fixture('Gateway', { ip: 'gateway.invalid' });
        assert.deepEqual(commands, ['project']);
        assert.deepEqual(requests, []);
    });

    it('keeps the gateway channel IDs and reports connection until unload', async () => {
        const scenes = Array.from({ length: 16 }, (_, NUMBER) => ({ NUMBER, TYPE: 'SCENE' }));
        const project = {
            ITEMS: [
                ...scenes,
                { NUMBER: 16, TYPE: 'DIMMER', NAME: 'Desk' },
                { NUMBER: 17, TYPE: 'BINAER', NAME: 'Hall' },
            ],
            LISTS: [],
        };
        const { options, states, commands } = await fixture('Gateway', { ip: 'gateway.invalid' }, project);
        assert.deepEqual(states.get('info.connection'), { val: true, ack: true });
        assert.deepEqual(states.get('channel16.NAME'), { val: 'Desk', ack: true });
        assert.deepEqual(states.get('channel17.NAME'), { val: 'Hall', ack: true });
        assert.deepEqual(JSON.parse(states.get('eNet.subscribeable_channels').val), [16, 17]);
        assert.deepEqual(commands, ['project']);
        options.unload(() => {});
        assert.deepEqual(states.get('info.connection'), { val: false, ack: true });
    });

    it('does not send acknowledged feedback back to the gateway', async () => {
        const { options, commands, lookups } = await fixture('Gateway');
        options.stateChange('enet.0.channel16.LEVEL', { val: 63, ack: true });
        options.stateChange('enet.0.channel17.STATE', { val: true, ack: true });
        options.stateChange('enet.0.channel17.STATE', null);
        options.stateChange('enet.0.info.connection', { val: true, ack: false });
        assert.deepEqual(lookups, []);
        assert.deepEqual(commands, []);
    });

    it('routes unacknowledged writes to the original switch and dimmer channels', async () => {
        const { options, commands } = await fixture('Gateway');
        options.stateChange('enet.0.channel17.STATE', { val: false, ack: false });
        options.stateChange('enet.0.channel16.LEVEL', { val: 0, ack: false });
        assert.deepEqual(commands, [
            ['switch', '17', false],
            ['dimmer', '16', 0],
        ]);
    });

    for (const ssl of [false, true]) {
        const protocol = ssl ? 'https' : 'http';
        it(`starts the Smart Home Server handshake using ${protocol} without opening a gateway`, async () => {
            const port = ssl ? 8443 : 8080;
            const { options, commands, requests, lookups } = await fixture('Server', {
                ip: 'server.invalid',
                connection_type_ssl: ssl,
                connection_port: port,
            });
            assert.equal(requests.length, 1);
            assert.equal(requests[0].protocol, protocol);
            assert.equal(requests[0].path, '/jsonrpc/management');
            assert.equal(requests[0].port, port);
            assert.equal(requests[0].body.method, 'getDigestAuthentificationInfos');
            options.stateChange('enet.0.room.device.value', { val: true, ack: true });
            options.stateChange('enet.0.channel17.STATE', { val: true, ack: false });
            assert.deepEqual(lookups, []);
            assert.deepEqual(commands, []);
        });
    }
});
