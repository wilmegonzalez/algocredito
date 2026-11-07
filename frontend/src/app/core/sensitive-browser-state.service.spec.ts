import {ToastService} from './toast.service';
import {UndoService} from '../shared/services/undo.service';
import {of} from 'rxjs';
import { ConfirmationService } from './confirmation.service';
import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { signal } from '@angular/core';
import { SensitiveBrowserStateService, type SensitiveIdentity } from './sensitive-browser-state.service';
import { SessionService } from './session.service';
import { DraftStorageService } from '../shared/services/draft-storage.service';
import { FormDraftSession } from '../shared/services/form-draft';
const identity = (sessionId = 's1', userId = 'u1', tenantId = 't1', expiresAt = '2099-01-01T00:00:00Z'): SensitiveIdentity => ({ sessionId, userId, tenantId, expiresAt });
describe('R03 sensitive document state', () => {
    let state: SensitiveBrowserStateService;
    const session = signal({ organization: { id: 't1' }, user: { id: 'u1' } });
    beforeEach(() => { localStorage.removeItem('algocredito.privacy.epoch'); TestBed.configureTestingModule({ providers: [{ provide: SessionService, useValue: { session } }] }); state = TestBed.inject(SensitiveBrowserStateService); state.activate(identity()); session.set({ organization: { id: 't1' }, user: { id: 'u1' } }); });
    afterEach(() => { TestBed.resetTestingModule(); localStorage.removeItem('algocredito.privacy.epoch'); });
    it('recovers only within the same document and excludes credentials even if a caller supplies them', () => {
        const storage = TestBed.inject(DraftStorageService), first = new FormDraftSession(storage, 'client');
        first.open({});
        first.save({ name: 'Synthetic name', email: 'synthetic@example.test', password: 'Do-not-store-987', nested: { totpCode: '123456' } });
        const restored = new FormDraftSession(storage, 'client').open({}) as Record<string, unknown>;
        expect(restored['name']).toBe('Synthetic name');
        expect(JSON.stringify(restored)).not.toContain('Do-not-store');
        expect(JSON.stringify(restored)).not.toContain('123456');
        expect(JSON.stringify(localStorage)).not.toContain('Synthetic name');
        expect(JSON.stringify(sessionStorage)).not.toContain('Synthetic name');
    });
    it('logout fences late saves and discards from mounted forms even after another identity enters', () => {
        const storage = TestBed.inject(DraftStorageService), first = new FormDraftSession(storage, 'client');
        first.open({});
        first.save({ first: 'Old person', last: 'Private' });
        state.end();
        state.activate(identity('s2', 'u2'));
        session.set({ organization: { id: 't1' }, user: { id: 'u2' } });
        first.save({ first: 'Late old person', last: 'Private' });
        expect(storage.restore('client')).toBeNull();
        const second = new FormDraftSession(storage, 'client');
        second.open({});
        second.save({ first: 'New person', last: 'Protected' });
        first.completed();
        expect(storage.restore<Record<string, string>>('client')?.value['first']).toBe('New person');
    });
    it('same session refresh preserves the draft; institution and server-session changes erase it', () => {
        const storage = TestBed.inject(DraftStorageService), id = storage.createId();
        storage.save('client', id, { name: 'Private person', email: 'test@example.test' });
        state.activate(identity());
        expect(storage.restore('client')).not.toBeNull();
        state.activate(identity('s1', 'u1', 't2'));
        expect(storage.restore('client')).toBeNull();
        expect(storage.save('client', id, { name: 'Late', email: 'test@example.test' })).toBeFalse();
    });
    /** BroadcastChannel entrega en otra tarea: bajo carga, 30 ms fijos no bastan. */
    const delivered = async (condition: () => boolean) => {
        for (const start = Date.now(); !condition() && Date.now() - start < 2000;)
            await new Promise(resolve => setTimeout(resolve, 10));
    };
    it('otra identidad que entra en otra pestaña invalida esta sin esperar; la misma sesión no', async () => {
        const peer = new BroadcastChannel('algocredito.privacy');
        const pause = () => new Promise(resolve => setTimeout(resolve, 30));
        try {
            state.activate(identity());
            state.write('data', { name: 'Private' }, state.capture());
            peer.postMessage({ scope: JSON.stringify(['u1', 't1', 's1']) });
            await pause();
            expect(state.blocked()).toBeFalse();
            expect(state.read('data')).toEqual({ name: 'Private' });
            peer.postMessage({ scope: JSON.stringify(['u2', 't1', 's2']) });
            await delivered(() => state.blocked());
            expect(state.blocked()).toBeTrue();
            expect(state.read('data')).toBeNull();
            expect(localStorage.getItem('algocredito.privacy.epoch')).toBeNull();
        }
        finally {
            peer.close();
        }
    });
    it('anuncia una identidad nueva a las demás pestañas sin escribirla en disco', async () => {
        const peer = new BroadcastChannel('algocredito.privacy');
        const seen: unknown[] = [];
        peer.onmessage = (event) => seen.push(event.data);
        try {
            state.end(false);
            state.activate(identity('s9', 'u9'));
            state.activate(identity('s9', 'u9'));
            await delivered(() => seen.length > 0);
            await new Promise(resolve => setTimeout(resolve, 30));
            expect(seen).toEqual([{ scope: JSON.stringify(['u9', 't1', 's9']) }]);
            expect(JSON.stringify(localStorage)).not.toContain('s9');
        }
        finally {
            peer.close();
        }
    });
    it('expiry purges proactively and refuses an old session from a delayed response', fakeAsync(() => {
        state.activate(identity('short', 'u1', 't1', new Date(Date.now() + 1000).toISOString()));
        const lease = state.capture();
        state.write('data', { name: 'Private' }, lease);
        tick(1001);
        expect(state.blocked()).toBeTrue();
        expect(state.read('data')).toBeNull();
        state.activate(identity('short'));
        expect(state.capture()).toBeNull();
        state.activate(identity('fresh'));
        expect(state.capture()).not.toBeNull();
    }));
    it('a cross-tab marker invalidates old writers synchronously, even before storage-event delivery', () => {
        const lease = state.capture();
        state.write('data', 'private', lease);
        localStorage.setItem('algocredito.privacy.epoch', 'another-tab-boundary');
        expect(state.write('data', 'late', lease)).toBeFalse();
        expect(state.read('data')).toBeNull();
        expect(state.blocked()).toBeTrue();
    });
    it('cleans only owned legacy PII keys, retaining visual preferences and foreign app keys', () => {
        localStorage.setItem('algocredito.draft.client.t.u', 'private');
        sessionStorage.setItem('algocredito.favorite.t.u', 'private');
        localStorage.setItem('algocredito.theme', 'dark');
        localStorage.setItem('foreign-app', 'retain');
        state.end();
        expect(localStorage.getItem('algocredito.draft.client.t.u')).toBeNull();
        expect(sessionStorage.getItem('algocredito.favorite.t.u')).toBeNull();
        expect(localStorage.getItem('algocredito.theme')).toBe('dark');
        expect(localStorage.getItem('foreign-app')).toBe('retain');
        localStorage.removeItem('foreign-app');
        localStorage.removeItem('algocredito.theme');
    });
    it('old callbacks cannot mutate the store, reads are independent copies, and cleanup callbacks run', () => {
        const cleaner = jasmine.createSpy();
        state.onClear(cleaner);
        const lease = state.capture();
        state.write('data', { name: 'Private' }, lease);
        const value = state.read<{
            name: string;
        }>('data')!;
        value.name = 'Changed outside';
        expect(state.read<{
            name: string;
        }>('data')?.name).toBe('Private');
        state.end();
        expect(cleaner).toHaveBeenCalled();
        expect(state.write('data', 'late', lease)).toBeFalse();
    });
    it('keeps memory recovery when disk storage is denied and rejects noncloneable payloads', () => {
        spyOn(Storage.prototype, 'getItem').and.throwError('Storage denied');
        spyOn(Storage.prototype, 'setItem').and.throwError('Storage denied');
        const lease = state.capture();
        expect(state.write('safe', { name: 'Private' }, lease)).toBeTrue();
        expect(state.read('safe')).toEqual({ name: 'Private' });
        expect(state.write('unsupported', () => undefined, lease)).toBeFalse();
        state.end();
        expect(state.read('safe')).toBeNull();
    });
    it('removes a privileged confirmation and resolves it as cancelled at a privacy boundary', async () => {
        const confirmation = TestBed.inject(ConfirmationService);
        const decision = confirmation.ask({ title: 'Private confirmation', message: 'Private data' });
        state.end();
        expect(await decision).toBeFalse();
        expect(confirmation.request()).toBeNull();
    });
    it('exposes an identity boundary even if a new identity activates in the same turn', () => {
        const before = state.contextVersion();
        state.activate(identity());
        expect(state.contextVersion()).toBe(before);
        state.activate(identity('s2', 'u2'));
        expect(state.blocked()).toBeFalse();
        expect(state.contextVersion()).toBeGreaterThan(before);
    });

    it('a delayed retired identity cannot leave a newer private context accessible', () => {
        state.end(); state.activate(identity('fresh', 'u2'));
        state.write('new', 'New private work', state.capture());
        state.activate(identity());
        expect(state.blocked()).toBeTrue();
        expect(state.read('new')).toBeNull();
    });

    it('clears existing notices and refuses a late undo notice from another identity', () => {
        const toast = TestBed.inject(ToastService), undo = TestBed.inject(UndoService), lease = state.capture();
        toast.info('Cliente sintético'); state.end();
        expect(toast.messages()).toEqual([]);
        state.activate(identity('fresh', 'u2'));
        undo.present({operation:'CLIENT_ARCHIVED',subject:'Nombre anterior',reverse:()=>of(null)},lease);
        expect(undo.offer()).toBeNull();
    });

});
