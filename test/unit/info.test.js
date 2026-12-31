'use strict';

const { describe, it } = require('mocha');
const assert = require('node:assert/strict');
const migrateInfo = require('../../lib/info');
const { instanceObjects } = require('../../io-package.json');

describe('Information state upgrades', () => {
    it('updates legacy metadata once and keeps custom labels and the event switch', async () => {
        const objects = new Map();
        for (const { _id, common, type } of instanceObjects) {
            if (type === 'state') {
                objects.set(_id, {
                    type,
                    common: {
                        ...common,
                        name: 'Custom name',
                        write: true,
                        role: _id === 'info.connection' ? 'indicator.connected' : 'value',
                    },
                    native: { custom: true },
                });
            }
        }
        let writes = 0;
        const adapter = {
            async getObjectAsync(id) {
                return objects.get(id);
            },
            async extendObjectAsync(id, patch) {
                writes++;
                assert.deepEqual(Object.keys(patch), ['common']);
                Object.assign(objects.get(id).common, patch.common);
            },
        };
        await migrateInfo(adapter);
        await migrateInfo(adapter);
        assert.equal(writes, 5);
        for (const [id, obj] of objects) {
            assert.equal(obj.common.name, 'Custom name');
            assert.deepEqual(obj.native, { custom: true });
            assert.equal(obj.common.write, id === 'info.requestEvents');
        }
        assert.equal(objects.get('info.connection').common.role, 'indicator.connected');
        assert.equal(objects.get('info.requestEvents').common.role, 'switch');
        for (const id of ['info.CounterID', 'info.ICP', 'info.SessionID']) {
            assert.equal(objects.get(id).common.type, 'string');
            assert.equal(objects.get(id).common.role, 'text');
        }
    });

    for (const def of ['0', 0]) {
        it(`repairs a numeric counter with a ${typeof def} default exactly once`, async () => {
            const common = { name: 'Zähler', type: 'number', role: 'value', def, read: true, write: true };
            const patches = [];
            const adapter = {
                async getObjectAsync(id) {
                    return id === 'info.CounterID' ? { type: 'state', common } : null;
                },
                async extendObjectAsync(id, patch) {
                    patches.push([id, patch]);
                    Object.assign(common, patch.common);
                },
            };
            await migrateInfo(adapter);
            await migrateInfo(adapter);
            assert.deepEqual(patches, [
                ['info.CounterID', { common: { type: 'string', role: 'text', def: '0', write: false } }],
            ]);
            assert.equal(common.name, 'Zähler');
        });
    }

    it('leaves custom numeric counters alone', async () => {
        for (const custom of [
            { role: 'value.time' },
            { def: 1 },
            { unit: 's' },
            { min: 0 },
            { states: { 0: 'Off' } },
        ]) {
            const common = { type: 'number', role: 'value', def: '0', write: true, ...custom };
            let writes = 0;
            await migrateInfo({
                async getObjectAsync(id) {
                    return id === 'info.CounterID' ? { type: 'state', common } : null;
                },
                async extendObjectAsync() {
                    writes++;
                },
            });
            assert.equal(writes, 0);
        }
    });

    it('skips missing, retyped or customized objects and continues after a read error', async () => {
        const warnings = [];
        const writes = [];
        await migrateInfo({
            log: { warn: message => warnings.push(message) },
            async getObjectAsync(id) {
                if (id === 'info.connection') {
                    throw new Error('test failure');
                }
                if (id === 'info.ICP') {
                    return null;
                }
                const type = id === 'info.CounterID' ? 'string' : 'boolean';
                const role = id === 'info.CounterID' ? 'custom' : 'value';
                return { type: 'state', common: { type, role, write: false } };
            },
            async extendObjectAsync(id, patch) {
                writes.push([id, patch]);
            },
        });
        assert.equal(warnings.length, 1);
        assert.deepEqual(writes, [['info.requestEvents', { common: { role: 'switch' } }]]);
    });
});
