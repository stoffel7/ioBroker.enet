'use strict';

const { describe, it, beforeEach } = require('mocha');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const proxyquire = require('proxyquire').noCallThru();

const separator = '\r\n\r\n';
const frame = message => JSON.stringify(message) + separator;

class Socket extends EventEmitter {
    writes = [];

    connect(port, host, ready) {
        this.endpoint = { port, host };
        ready();
    }

    setTimeout() {}

    write(data) {
        assert.ok(data.endsWith(separator));
        this.writes.push(JSON.parse(data));
    }
}

const gateway = proxyquire('../../lib/gateway', { net: { Socket } });

describe('Mobile Gate protocol (simulated TCP)', () => {
    let gw;
    beforeEach(() => {
        gw = gateway({ host: 'gateway.invalid' });
    });

    it('subscribes to the requested channels and matches the reply only once', () => {
        const replies = [];
        gw.signIn([16, 17], (error, result) => replies.push({ error, result }));
        assert.deepEqual(gw.client.endpoint, { host: 'gateway.invalid', port: 9050 });
        const [request] = gw.client.writes;
        assert.equal(request.CMD, 'ITEM_VALUE_SIGN_IN_REQ');
        assert.equal(request.PROTOCOL, '0.03');
        assert.deepEqual(request.ITEMS, [16, 17]);
        const reply = { CMD: 'ITEM_VALUE_SIGN_IN_RES', ITEMS: [16, 17] };
        gw.client.emit('data', frame({ CMD: 'PROJECT_LIST_RES' }) + frame(reply) + frame(reply));
        assert.deepEqual(replies, [{ error: null, result: reply }]);
        assert.equal(gw.listenerCount('gateway'), 0);
    });

    it('rejects invalid subscriptions before connecting', () => {
        const errors = [];
        gw.signIn(null, err => errors.push(err));
        assert.equal(errors.length, 1);
        assert.ok(errors[0] instanceof Error);
        assert.equal(gw.client.endpoint, undefined);
        assert.deepEqual(gw.client.writes, []);
    });

    it('buffers split frames, handles multiple updates and routes by channel', () => {
        const updates = [];
        for (const id of ['16', '17']) {
            gw.on(id, (err, value) => updates.push([id, err, value]));
        }
        const dimmer = { NUMBER: 16, VALUE: 63, SETPOINT: 70, STATE: 'ON' };
        const light = { NUMBER: '17', STATE: 'OFF' };
        const first = frame({ CMD: 'ITEM_UPDATE_IND', VALUES: [dimmer, light] });
        const second = frame({ CMD: 'ITEM_UPDATE_IND', VALUES: [{ ...dimmer, VALUE: 0 }] });
        gw.client.emit('data', Buffer.from(first.slice(0, -2)));
        assert.deepEqual(updates, []);
        gw.client.emit('data', Buffer.from(first.slice(-2) + second));
        assert.deepEqual(updates, [
            ['16', null, dimmer],
            ['17', null, light],
            ['16', null, { ...dimmer, VALUE: 0 }],
        ]);
    });

    it('reports a parse failure and continues with the next complete frame', () => {
        const messages = [];
        gw.on('gateway', (error, message) => messages.push({ error, message }));
        const valid = { CMD: 'PROJECT_LIST_RES', ITEMS: [] };
        gw.client.emit('data', `{${separator}${frame(valid)}`);
        assert.ok(messages[0].error instanceof SyntaxError);
        assert.deepEqual(messages[1], { error: null, message: valid });
    });

    it('cleans up a pending request on disconnection', () => {
        const errors = [];
        gw.getProjectList(err => errors.push(err));
        gw.emit('gateway', null, null);
        assert.equal(errors.length, 1);
        assert.match(errors[0].message, /disconnected/i);
        assert.equal(gw.listenerCount('gateway'), 0);
    });

    const cases = [
        { label: 'on', send: client => client.setValue(17, true, false), expected: { NUMBER: 17, STATE: 'ON' } },
        { label: 'off', send: client => client.setValue(17, false, false), expected: { NUMBER: 17, STATE: 'OFF' } },
        {
            label: 'dimmer at zero',
            send: client => client.setValueDim(16, 0),
            expected: { NUMBER: 16, STATE: 'VALUE_DIMM', VALUE: 0 },
        },
        {
            label: 'blind position',
            send: client => client.setValueBlind(20, 75),
            expected: { NUMBER: 20, STATE: 'VALUE_BLINDS', VALUE: 75 },
        },
    ];
    for (const { label, send, expected } of cases) {
        it(`encodes ${label} without sending to hardware`, () => {
            send(gw);
            assert.equal(gw.client.writes.length, 1);
            const [message] = gw.client.writes;
            assert.equal(message.CMD, 'ITEM_VALUE_SET');
            assert.deepEqual(message.VALUES, [expected]);
        });
    }
});
