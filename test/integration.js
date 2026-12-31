'use strict';

const path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { tests } = require('@iobroker/testing');

tests.integration(path.join(__dirname, '..'), {
    defineAdditionalTests({ suite, it }) {
        // Each suite gets its own database and a fresh, single-use adapter process.
        for (const [type, def, val] of [
            ['string', '0', '0042'],
            ['number', '0', '42'],
            ['number', 0, 42],
        ]) {
            suite(`CounterID upgrade from ${type} with a ${typeof val} value`, getHarness => {
                it('preserves the counter and the event switch', async function () {
                    this.timeout(60000);
                    const h = getHarness();
                    const counter = 'enet.0.info.CounterID';
                    const events = 'enet.0.info.requestEvents';
                    const common = { name: 'Custom label', role: 'value', read: true, write: true };
                    await h.objects.setObjectAsync(counter, {
                        type: 'state',
                        common: { ...common, type, def },
                        native: { custom: true },
                    });
                    await h.objects.setObjectAsync(events, {
                        type: 'state',
                        common: { ...common, type: 'boolean' },
                        native: {},
                    });
                    await h.states.setStateAsync(counter, { val, ack: true });
                    await h.states.setStateAsync(events, { val: false, ack: true });
                    const before = await h.states.getStateAsync(counter);
                    try {
                        await h.startAdapter();
                        for (let i = 0; i < 100; i++) {
                            if ((await h.objects.getObjectAsync(events))?.common.role === 'switch') {
                                break;
                            }
                            await delay(100);
                        }
                        const obj = await h.objects.getObjectAsync(counter);
                        assert.equal(obj.common.name, 'Custom label');
                        assert.equal(obj.native.custom, true);
                        assert.equal(obj.common.type, 'string');
                        assert.equal(obj.common.def, '0');
                        assert.equal(obj.common.role, 'text');
                        assert.equal(obj.common.write, false);
                        const after = await h.states.getStateAsync(counter);
                        assert.equal(after.val, val);
                        assert.equal(after.ack, before.ack);
                        assert.equal(after.ts, before.ts);
                        const flag = await h.objects.getObjectAsync(events);
                        assert.equal(flag.common.name, 'Custom label');
                        assert.equal(flag.common.role, 'switch');
                        assert.equal(flag.common.write, true);
                        assert.equal((await h.states.getStateAsync(events)).val, false);
                    } finally {
                        await h.stopAdapter();
                    }
                });
            });
        }
    },
});
