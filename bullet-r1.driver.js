// Firescope 1.0.3 "Bullet R1" driver for Bullet R1 v2 firmware 668 over a serial (CDC) port.
// Replaces out-tsc/app/driver/drivers/bullet-r1.driver.js.
//
// v2: heater/fan control that moves one step at a time and checks the roaster's reported level
// after every step. Byte positions for power, fan, drum and status confirmed by recording 2026-12-06.
// Power, fan, drum and main button commands confirmed on fw 668 in Firescope, 2026-12-06.
import logger from 'electron-log';
import { SerialPort } from 'serialport';
import { eValueType } from '../driver.constant.js';
import { BaseDriver } from './base.driver.js';

// Set to false to make Firescope's power and airflow controls do nothing again.
const ENABLE_HEATER_FAN_WRITE = true;
// ET source: 'ibts' = IR bean sensor (a0 f32@4), 'exhaust' = a0 u16@44 / 10 (unverified meaning).
const ET_SOURCE = 'ibts';

const VID = '0483';
const PIDS = ['a27e', '5741'];

const STATE_ROASTING = 6;
const STEP_TIMEOUT_MS = 2000; // how long a step may take to show up in the reported level
const STEP_POLL_MS = 50; // MIN_GAP_MS still applies after the command
const RETRY_BLOCK_MS = 10000; // after a step misbehaves, ignore Firescope's automatic resends of the same target
// Asked again before it has new data (it refreshes up to about every 0.5 s), the roaster answers at once
// with an all-zero frame. Ask again shortly after a blank; only real silence waits for the reply timeout.
const BLANK_GAP_MS = 50;
const BLANK_TRIES = 15;
const MIN_GAP_MS = 100;
const REPLY_TIMEOUT_MS = 300;
const REPLY_TRIES = 3;
const FRESH_MS = 250; // Firescope queues reads while one is slow; answer the queue from a just-read value
const CONTROLS = {
    heater: { name: 'power', min: 0, max: 9, up: [0x34, 0x01, 0xaa, 0xaa], down: [0x34, 0x02, 0xaa, 0xaa] },
    fan: { name: 'fan', min: 1, max: 12, up: [0x31, 0x01, 0xaa, 0xaa], down: [0x31, 0x02, 0xaa, 0xaa] },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class BulletR1Driver extends BaseDriver {
    static CMD_STATUS = [0x30, 0x01];
    static CMD_PRS = [0x30, 0x01, 0x00, 0x00];
    static ID_STATE = 0xa0;
    static FRAME = 64;

    port = null;
    rx = Buffer.alloc(0);
    waiter = null;
    bt = 0;
    et = 0;
    heater = 0;
    fan = 0;
    drum = 0;
    r1state = 0;
    busy = false;
    lock = Promise.resolve();
    targets = { heater: null, fan: null };
    stepping = { heater: false, fan: false };
    blocked = { heater: null, fan: null };
    lastIo = 0;
    lastOk = 0;
    inflight = null;

    async connect() {
        if (this.port) {
            return;
        }
        let path = process.env.FIRESCOPE_R1_PORT || this.network?.path;
        if (!path) {
            const ports = await SerialPort.list();
            const hit = ports.find(
                (p) => (p.vendorId || '').toLowerCase() === VID && PIDS.includes((p.productId || '').toLowerCase()),
            );
            if (!hit) {
                logger.error('R1: no serial port with VID 0483; found', ports.map((p) => p.path));
                throw new Error('Aillio R1 serial port not found (is it a COM port in Device Manager?)');
            }
            path = hit.path;
        }
        logger.info('R1: opening serial port', path);
        await new Promise((resolve, reject) => {
            this.port = new SerialPort({ path, baudRate: 115200, autoOpen: false });
            this.port.on('data', (d) => this.onData(d));
            this.port.on('error', (e) => logger.warn('R1 serial error', e));
            this.port.on('close', () => {
                this.connected = false;
                this.port = null;
            });
            this.port.open((err) => (err ? reject(err) : resolve()));
        });
        await new Promise((r) => this.port.set({ dtr: true, rts: true }, () => r()));
        this.connected = true;
    }

    disconnect() {
        const p = this.port;
        this.port = null;
        this.connected = false;
        this.busy = false;
        this.targets = { heater: null, fan: null };
        if (p && p.isOpen) {
            p.close(() => {});
        }
    }

    onData(d) {
        this.rx = Buffer.concat([this.rx, d]);
        if (this.waiter && this.rx.length >= BulletR1Driver.FRAME) {
            const w = this.waiter;
            this.waiter = null;
            w();
        }
    }

    // One conversation with the roaster at a time, so commands and status requests never overlap.
    exclusive(fn, gap = MIN_GAP_MS) {
        const run = this.lock.then(async () => {
            const wait = this.lastIo + gap - Date.now();
            if (wait > 0) await sleep(wait);
            try {
                return await fn();
            } finally {
                this.lastIo = Date.now();
            }
        });
        this.lock = run.catch(() => {});
        return run;
    }

    sendCmd(cmd) {
        return new Promise((resolve, reject) => {
            if (!this.port) return reject(new Error('serial port not open'));
            this.port.write(Buffer.from(cmd), (err) => (err ? reject(err) : resolve()));
        });
    }

    async readFrame(timeoutMs = REPLY_TIMEOUT_MS) {
        const need = BulletR1Driver.FRAME;
        const deadline = Date.now() + timeoutMs;
        while (this.rx.length < need) {
            const left = deadline - Date.now();
            if (left <= 0) throw new Error(`short read: ${this.rx.length}/${need}`);
            await new Promise((resolve) => {
                const t = setTimeout(() => { this.waiter = null; resolve(); }, left);
                this.waiter = () => { clearTimeout(t); resolve(); };
            });
        }
        const f = this.rx.subarray(0, need);
        this.rx = this.rx.subarray(need);
        return Buffer.from(f);
    }

    async request(cmd, wantId) {
        this.rx = Buffer.alloc(0);
        await this.sendCmd(cmd);
        for (let i = 0; i < 4; i++) {
            const f = await this.readFrame();
            if (f[0] === wantId) return f;
            if (f.every((x) => x === 0)) return null; // blank: no new data yet
        }
        throw new Error('unexpected reply id');
    }

    // Reads the roaster's current state, or throws. Never leaves old values looking fresh to the step logic.
    // Callers share one request, because each batch of data can only be fetched once.
    refresh() {
        if (!this.inflight) {
            this.inflight = this.fetchState().finally(() => {
                this.inflight = null;
            });
        }
        return this.inflight;
    }

    async fetchState() {
        let a = null;
        let silent = 0;
        let blank = 0;
        while (!a) {
            try {
                a = await this.exclusive(
                    () => this.request(BulletR1Driver.CMD_STATUS, BulletR1Driver.ID_STATE),
                    blank ? BLANK_GAP_MS : MIN_GAP_MS,
                );
            } catch (error) {
                if (++silent >= REPLY_TRIES || !this.port) throw error;
                continue;
            }
            if (!a && ++blank >= BLANK_TRIES) throw new Error('roaster sends only blank replies');
        }
        this.lastOk = Date.now();
        this.bt = Math.round(a.readFloatLE(16) * 10) / 10; // K-type probe
        this.et =
            ET_SOURCE === 'exhaust'
                ? Math.round(a.readUInt16LE(44)) / 10
                : Math.round(a.readFloatLE(4) * 10) / 10; // IBTS
        this.heater = a[50];
        this.fan = a[51];
        this.drum = a[53];
        this.r1state = a[59];
    }

    async read() {
        // While a change is running, its own checks keep the values current.
        const changing = this.stepping.heater || this.stepping.fan;
        if (this.port && !this.busy && !changing && Date.now() - this.lastOk > FRESH_MS) {
            this.busy = true;
            try {
                await this.refresh();
            } catch (error) {
                logger.warn('R1: error reading values:', error);
                if (!this.port || !this.port.isOpen) {
                    this.disconnect();
                }
            } finally {
                this.busy = false;
            }
        }
        const current = {
            bt: this.bt,
            et: this.et,
            power: this.heater,
            airflowDamper: this.fan,
            drumSpeed: this.drum,
            status: this.r1state,
        };
        return Object.entries(current).map(([label, value]) => ({ label, value }));
    }

    async write(machineWrite) {
        if (!this.port) return;
        const t = machineWrite.valueType;
        if (t === eValueType.STATUS) {
            logger.info('R1: main button press sent, status was', this.r1state);
            await this.exclusive(() => this.sendCmd(BulletR1Driver.CMD_PRS));
        } else if (t === eValueType.DRUM_SPEED) {
            const v = Math.floor(Number(machineWrite.value));
            if (!Number.isFinite(v)) return;
            await this.exclusive(() => this.sendCmd([0x32, 0x01, Math.max(1, Math.min(9, v)), 0x00]));
        } else if (t === eValueType.POWER || t === eValueType.AIRFLOW_DAMPER) {
            if (!ENABLE_HEATER_FAN_WRITE) {
                logger.warn('R1: heater/fan write ignored (disabled)', t, machineWrite.value);
                return;
            }
            await this.setLevel(t === eValueType.POWER ? 'heater' : 'fan', machineWrite.value);
        }
    }

    // Moves one step at a time towards the newest target. Stops on anything unexpected.
    async setLevel(key, value) {
        const c = CONTROLS[key];
        const wanted = Math.floor(Number(value));
        if (value === null || value === '' || !Number.isFinite(wanted)) {
            logger.warn(`R1: ${c.name} change ignored, not a number:`, value);
            return;
        }
        const goal = Math.max(c.min, Math.min(c.max, wanted));
        const b = this.blocked[key];
        if (b && b.goal === goal && Date.now() < b.until) {
            b.until = Date.now() + RETRY_BLOCK_MS;
            return;
        }
        this.blocked[key] = null;
        this.targets[key] = goal;
        if (this.stepping[key]) {
            return; // the running loop picks up the new target before its next step
        }
        this.stepping[key] = true;
        try {
            if (Date.now() - this.lastOk > FRESH_MS) await this.refresh();
            for (;;) {
                // Values here are at most 0.25 s old: read above, or by the check that confirmed the last step.
                const from = this[key];
                const target = this.targets[key];
                if (target === null || from === target) return;
                if (this.r1state !== STATE_ROASTING) throw new Error(`roaster is not roasting (status ${this.r1state})`);
                if (from < c.min || from > c.max) throw new Error(`reported level ${from} is out of range`);
                const expected = from + Math.sign(target - from);
                await this.exclusive(() => this.sendCmd(expected > from ? c.up : c.down));
                const deadline = Date.now() + STEP_TIMEOUT_MS;
                do {
                    await sleep(STEP_POLL_MS);
                    await this.refresh();
                } while (this[key] === from && Date.now() < deadline);
                if (this[key] !== expected) {
                    this.blocked[key] = { goal: this.targets[key] ?? target, until: Date.now() + RETRY_BLOCK_MS };
                    throw new Error(`expected ${from} -> ${expected}, roaster reports ${this[key]}`);
                }
                logger.info(`R1: ${c.name} ${from} -> ${expected} (target ${target})`);
            }
        } catch (error) {
            logger.warn(`R1: ${c.name} change stopped:`, error.message);
        } finally {
            this.targets[key] = null;
            this.stepping[key] = false;
        }
    }
}
