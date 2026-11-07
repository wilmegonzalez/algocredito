import { DestroyRef, Injectable, inject } from '@angular/core';
import { SessionService } from '../../core/session.service';
import { SensitiveBrowserStateService, type SensitiveLease } from '../../core/sensitive-browser-state.service';
import { DRAFT_VERSION, draftKey, isUsableDraft, worthSaving, type StoredDraft } from './draft-storage.logic';
/** Drafts are document-memory only, never browser disk storage. Leases fence mounted/late writers. */
@Injectable({ providedIn: 'root' })
export class DraftStorageService {
    private readonly session = inject(SessionService);
    private readonly state = inject(SensitiveBrowserStateService);
    private readonly leases = new Map<string, SensitiveLease>();
    constructor() { const unsubscribe = this.state.onClear(() => this.leases.clear()); inject(DestroyRef).onDestroy(unsubscribe); }
    createId(): string { const id = crypto.randomUUID(), lease = this.state.capture(); if (lease)
        this.leases.set(id, lease); return id; }
    private keyFor(kind: string) { const s = this.session.session(); return s?.organization?.id && s.user?.id ? draftKey({ kind, tenantId: s.organization.id, userId: s.user.id }) : null; }
    save<T extends Record<string, unknown>>(kind: string, draftId: string, value: T, options: {
        ignoreFields?: readonly string[];
    } = {}): boolean {
        const key = this.keyFor(kind), lease = this.leases.get(draftId) ?? null;
        if (!key || !this.state.matches(lease))
            return false;
        const cleaned = stripSecrets(value) as T;
        if (!worthSaving(cleaned, 2, options.ignoreFields ?? [])) {
            this.discard(kind, draftId);
            return false;
        }
        return this.state.write(key, { version: DRAFT_VERSION, draftId, savedAt: Date.now(), value: cleaned }, lease);
    }
    restore<T>(kind: string): StoredDraft<T> | null {
        const key = this.keyFor(kind);
        if (!key)
            return null;
        const draft = this.state.read<StoredDraft<T>>(key);
        if (!isUsableDraft(draft))
            return null;
        const lease = this.state.capture();
        if (!lease)
            return null;
        this.leases.set(draft.draftId, lease);
        return draft;
    }
    discard(kind: string, draftId?: string): void { const key = this.keyFor(kind), lease = draftId ? this.leases.get(draftId) ?? null : null; if (key)
        this.state.remove(key, lease); }
}
function stripSecrets(value: unknown): unknown {
    if (typeof Blob !== 'undefined' && value instanceof Blob)
        return undefined;
    if (value instanceof Date)
        return new Date(value.getTime());
    if (Array.isArray(value))
        return value.map(stripSecrets);
    if (value && typeof value === 'object')
        return Object.fromEntries(Object.entries(value).filter(([key]) => !/^(?:password|currentpassword|newpassword|temporarypassword|temppassword|passwordconfirmation|totp|totpcode|otp|accesstoken|refreshtoken|secret|mfasecret|recoverycode|credential)$/i.test(key.replace(/[_-]/g, ''))).map(([k, v]) => [k, stripSecrets(v)]));
    return value;
}
