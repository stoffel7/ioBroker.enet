'use strict';

const { instanceObjects } = require('../io-package.json');

// Only replace metadata shipped by earlier versions. Never change values or user labels.
const previousRoles = new Map([
    ['info.connection', 'indicator.connected'],
    ['info.CounterID', 'value'],
    ['info.ICP', 'value'],
    ['info.SessionID', 'value'],
    ['info.requestEvents', 'value'],
]);

/**
 * Update existing information states without replacing their objects.
 *
 * @param adapter Running instance.
 */
async function migrateInfo(adapter) {
    for (const { _id: id, common } of instanceObjects) {
        const previousRole = previousRoles.get(id);
        if (!previousRole) {
            continue;
        }
        try {
            const object = await adapter.getObjectAsync(id);
            if (object?.type !== 'state' || object.common?.role !== previousRole) {
                continue;
            }
            const current = object.common;
            const patch = {};
            if (current.type !== common.type) {
                // One upstream revision declared a number but still wrote strings.
                // Some controllers normalize its default from '0' to 0.
                if (
                    id !== 'info.CounterID' ||
                    current.type !== 'number' ||
                    (current.def !== '0' && current.def !== 0) ||
                    current.min != null ||
                    current.max != null ||
                    current.step != null ||
                    current.unit != null ||
                    current.states != null
                ) {
                    continue;
                }
                patch.type = common.type;
                patch.def = common.def;
            }
            if (previousRole !== common.role) {
                patch.role = common.role;
            }
            if (current.write === true && common.write === false) {
                patch.write = false;
            }
            if (Object.keys(patch).length) {
                await adapter.extendObjectAsync(id, { common: patch });
            }
        } catch (error) {
            adapter.log.warn(`Could not update metadata for ${id}: ${error.message}`);
        }
    }
}

module.exports = migrateInfo;
