import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  DEFAULT_CHECKLIST_ITEMS,
  FREE_BOX_LIMIT,
  hasUnlimitedBoxes,
  type BoxRecord,
  type BoxStatus,
  type ChecklistItemRecord,
  type ConditionProofRecord,
  type DeclutterItemRecord,
  type MoverBoxView,
  type PassTierId,
  type PriorityTagId,
  type RoomName,
  type ShareLinkRecord,
  type ShareRole,
  type UserProfile,
} from '../shared/types.js';

export interface PhotoStoreResult {
  key: string;
  sha256: string;
  contentType: string;
  bytes: number;
}

const ALLOWED_IMAGE_TYPES = new Map<string, string>([
  ['image/jpeg', 'jpg'],
  ['image/jpg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);

const MAX_PHOTO_BYTES = 2 * 1024 * 1024; // 2 MB compressed image cap

export class LocalDatabase {
  public db: DatabaseSync;
  public photosDir: string;

  constructor(dbPath: string, photosDir: string, schemaPath?: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    fs.mkdirSync(photosDir, { recursive: true });
    this.photosDir = photosDir;
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

    const resolvedSchema =
      schemaPath ||
      path.resolve(process.cwd(), 'cloudflare/d1-schema.sql');
    const sql = fs.readFileSync(resolvedSchema, 'utf8');
    this.db.exec(sql);
  }

  close() {
    this.db.close();
  }

  storePhoto(bytes: Uint8Array, contentType: string): PhotoStoreResult {
    const cleanType = contentType.split(';')[0].trim().toLowerCase();
    const ext = ALLOWED_IMAGE_TYPES.get(cleanType);
    if (!ext) {
      throw new Error('Unsupported image type. Use JPEG, PNG, or WebP.');
    }
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_PHOTO_BYTES) {
      throw new Error('Image size must be between 1 byte and 2 MB.');
    }
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    const key = `p_${crypto.randomUUID().replace(/-/g, '')}.${ext}`;
    fs.writeFileSync(path.join(this.photosDir, key), bytes);
    return { key, sha256, contentType: cleanType === 'image/jpg' ? 'image/jpeg' : cleanType, bytes: bytes.byteLength };
  }

  readPhoto(key: string): { bytes: Buffer; contentType: string } | null {
    if (!/^p_[a-f0-9]{32}\.(jpg|png|webp)$/.test(key)) return null;
    const full = path.join(this.photosDir, key);
    if (!fs.existsSync(full)) return null;
    const ext = key.split('.').pop();
    const contentType = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    return { bytes: fs.readFileSync(full), contentType };
  }

  upsertPiUser(piUid: string, piUsername: string): UserProfile {
    const now = new Date().toISOString();
    const existing = this.db
      .prepare('SELECT * FROM users WHERE pi_uid = ?')
      .get(piUid) as Record<string, unknown> | undefined;

    if (existing) {
      this.db
        .prepare('UPDATE users SET pi_username = ?, updated_at = ? WHERE id = ?')
        .run(piUsername, now, String(existing.id));
      return this.getUserById(String(existing.id))!;
    }

    const id = 'usr_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
    this.db
      .prepare(
        `INSERT INTO users (id, pi_uid, pi_username, move_date, move_title, pass_tier, pass_unlocked_at, created_at, updated_at)
         VALUES (?, ?, ?, NULL, 'My Move', 'free', NULL, ?, ?)`,
      )
      .run(id, piUid, piUsername, now, now);

    // Seed default countdown checklist for new user
    const ins = this.db.prepare(
      `INSERT INTO checklist_items (id, user_id, milestone, days_before, title, category, completed, completed_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, NULL, ?)`,
    );
    for (const item of DEFAULT_CHECKLIST_ITEMS) {
      ins.run('chk_' + crypto.randomUUID().replace(/-/g, '').slice(0, 14), id, item.milestone, item.daysBefore, item.title, item.category, now);
    }

    return this.getUserById(id)!;
  }

  getUserById(userId: string): UserProfile | null {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const cnt = this.db.prepare('SELECT COUNT(*) as c FROM boxes WHERE user_id = ?').get(userId) as { c: number };
    const passTier = (row.pass_tier as PassTierId) || 'free';
    return {
      id: String(row.id),
      piUid: String(row.pi_uid),
      piUsername: String(row.pi_username),
      moveDate: row.move_date ? String(row.move_date) : null,
      moveTitle: String(row.move_title || 'My Move'),
      passTier,
      passUnlockedAt: row.pass_unlocked_at ? String(row.pass_unlocked_at) : null,
      boxCount: Number(cnt?.c || 0),
      freeBoxLimit: FREE_BOX_LIMIT,
      unlimitedBoxes: hasUnlimitedBoxes(passTier),
    };
  }

  updateUserMoveSettings(userId: string, args: { moveDate?: string | null; moveTitle?: string }): UserProfile | null {
    const cur = this.getUserById(userId);
    if (!cur) return null;
    const now = new Date().toISOString();
    const nextDate = args.moveDate !== undefined ? (args.moveDate ? String(args.moveDate).slice(0, 20) : null) : cur.moveDate;
    const nextTitle = args.moveTitle !== undefined ? String(args.moveTitle).trim().slice(0, 80) || 'My Move' : cur.moveTitle;
    this.db
      .prepare('UPDATE users SET move_date = ?, move_title = ?, updated_at = ? WHERE id = ?')
      .run(nextDate, nextTitle, now, userId);
    return this.getUserById(userId);
  }

  private mapBox(row: Record<string, unknown>): BoxRecord {
    const photoKey = row.photo_key ? String(row.photo_key) : null;
    return {
      id: String(row.id),
      boxCode: String(row.box_code),
      room: String(row.room) as RoomName,
      items: JSON.parse(String(row.items_json || '[]')) as string[],
      priorities: JSON.parse(String(row.priorities_json || '[]')) as PriorityTagId[],
      isHeavy: Number(row.is_heavy) === 1,
      status: String(row.status) as BoxStatus,
      notes: String(row.notes || ''),
      storageUnit: String(row.storage_unit || ''),
      photoKey,
      photoUrl: photoKey ? `/api/photos/${photoKey}` : null,
      photoSha256: row.photo_sha256 ? String(row.photo_sha256) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  listBoxes(userId: string, filters?: { q?: string; room?: string; priority?: string; status?: string }): BoxRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM boxes WHERE user_id = ? ORDER BY created_at DESC, box_code DESC')
      .all(userId) as Record<string, unknown>[];
    let boxes = rows.map((r) => this.mapBox(r));
    if (filters?.room && filters.room !== 'all') {
      boxes = boxes.filter((b) => b.room === filters.room);
    }
    if (filters?.priority && filters.priority !== 'all') {
      boxes = boxes.filter((b) => b.priorities.includes(filters.priority as PriorityTagId));
    }
    if (filters?.status && filters.status !== 'all') {
      boxes = boxes.filter((b) => b.status === filters.status);
    }
    if (filters?.q && filters.q.trim()) {
      const needle = filters.q.trim().toLowerCase();
      boxes = boxes.filter(
        (b) =>
          b.boxCode.toLowerCase().includes(needle) ||
          b.room.toLowerCase().includes(needle) ||
          b.notes.toLowerCase().includes(needle) ||
          b.storageUnit.toLowerCase().includes(needle) ||
          b.priorities.some((p) => p.toLowerCase().includes(needle)) ||
          b.items.some((it) => it.toLowerCase().includes(needle)),
      );
    }
    return boxes;
  }

  nextBoxCode(userId: string): string {
    const rows = this.db.prepare('SELECT box_code FROM boxes WHERE user_id = ?').all(userId) as { box_code: string }[];
    let maxNum = 0;
    for (const r of rows) {
      const m = r.box_code.match(/(\d+)$/);
      if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
    }
    return `BOX-${String(maxNum + 1).padStart(3, '0')}`;
  }

  createBox(
    userId: string,
    input: {
      boxCode?: string;
      room: RoomName;
      items: string[];
      priorities: PriorityTagId[];
      isHeavy?: boolean;
      status?: BoxStatus;
      notes?: string;
      storageUnit?: string;
      photoKey?: string | null;
      photoSha256?: string | null;
    },
  ): BoxRecord {
    const now = new Date().toISOString();
    const id = 'box_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
    const code = (input.boxCode?.trim().toUpperCase().slice(0, 24) || this.nextBoxCode(userId));
    const cleanPhotoKey = input.photoKey && /^p_[a-f0-9]{32}\.(jpg|png|webp)$/.test(input.photoKey) ? input.photoKey : null;
    const cleanSha = input.photoSha256 && /^[a-f0-9]{64}$/.test(input.photoSha256) ? input.photoSha256 : null;

    this.db
      .prepare(
        `INSERT INTO boxes (id, user_id, box_code, room, items_json, priorities_json, is_heavy, status, notes, storage_unit, photo_key, photo_sha256, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        userId,
        code,
        input.room,
        JSON.stringify(input.items),
        JSON.stringify(input.priorities),
        input.isHeavy ? 1 : 0,
        input.status || 'packed',
        (input.notes || '').slice(0, 500),
        (input.storageUnit || '').slice(0, 120),
        cleanPhotoKey,
        cleanSha,
        now,
        now,
      );

    const row = this.db.prepare('SELECT * FROM boxes WHERE id = ?').get(id) as Record<string, unknown>;
    return this.mapBox(row);
  }

  updateBox(
    userId: string,
    boxId: string,
    patch: Partial<{
      room: RoomName;
      items: string[];
      priorities: PriorityTagId[];
      isHeavy: boolean;
      status: BoxStatus;
      notes: string;
      storageUnit: string;
      photoKey: string | null;
      photoSha256: string | null;
    }>,
  ): BoxRecord | null {
    const existingRow = this.db.prepare('SELECT * FROM boxes WHERE id = ? AND user_id = ?').get(boxId, userId) as Record<string, unknown> | undefined;
    if (!existingRow) return null;
    const cur = this.mapBox(existingRow);
    const now = new Date().toISOString();
    const nextPhotoKey =
      patch.photoKey !== undefined
        ? patch.photoKey && /^p_[a-f0-9]{32}\.(jpg|png|webp)$/.test(patch.photoKey)
          ? patch.photoKey
          : null
        : cur.photoKey;
    const nextSha =
      patch.photoSha256 !== undefined
        ? patch.photoSha256 && /^[a-f0-9]{64}$/.test(patch.photoSha256)
          ? patch.photoSha256
          : null
        : cur.photoSha256;

    this.db
      .prepare(
        `UPDATE boxes
         SET room = ?, items_json = ?, priorities_json = ?, is_heavy = ?, status = ?, notes = ?, storage_unit = ?, photo_key = ?, photo_sha256 = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
      )
      .run(
        patch.room ?? cur.room,
        JSON.stringify(patch.items ?? cur.items),
        JSON.stringify(patch.priorities ?? cur.priorities),
        (patch.isHeavy ?? cur.isHeavy) ? 1 : 0,
        patch.status ?? cur.status,
        (patch.notes ?? cur.notes).slice(0, 500),
        (patch.storageUnit ?? cur.storageUnit).slice(0, 120),
        nextPhotoKey,
        nextSha,
        now,
        boxId,
        userId,
      );

    const updated = this.db.prepare('SELECT * FROM boxes WHERE id = ?').get(boxId) as Record<string, unknown>;
    return this.mapBox(updated);
  }

  deleteBox(userId: string, boxId: string): boolean {
    const info = this.db.prepare('DELETE FROM boxes WHERE id = ? AND user_id = ?').run(boxId, userId);
    return Number(info.changes) > 0;
  }

  listShareLinks(userId: string): ShareLinkRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM share_links WHERE user_id = ? AND revoked = 0 ORDER BY created_at DESC')
      .all(userId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      token: String(r.token),
      role: String(r.role) as ShareRole,
      allowCheckoff: Number(r.allow_checkoff) === 1,
      label: String(r.label || ''),
      revoked: Number(r.revoked) === 1,
      createdAt: String(r.created_at),
    }));
  }

  createShareLink(userId: string, role: ShareRole, allowCheckoff: boolean, label?: string): ShareLinkRecord {
    const now = new Date().toISOString();
    const id = 'shr_' + crypto.randomUUID().replace(/-/g, '').slice(0, 14);
    const token = crypto.randomBytes(18).toString('base64url');
    this.db
      .prepare(
        `INSERT INTO share_links (id, user_id, token, role, allow_checkoff, label, revoked, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .run(id, userId, token, role, allowCheckoff ? 1 : 0, (label || (role === 'mover' ? 'Mover Crew Link' : 'Household Link')).slice(0, 80), now);

    return { id, token, role, allowCheckoff, label: (label || (role === 'mover' ? 'Mover Crew Link' : 'Household Link')).slice(0, 80), revoked: false, createdAt: now };
  }

  revokeShareLink(userId: string, linkId: string): boolean {
    const info = this.db.prepare('UPDATE share_links SET revoked = 1 WHERE id = ? AND user_id = ?').run(linkId, userId);
    return Number(info.changes) > 0;
  }

  getActiveShareLinkByToken(token: string): (ShareLinkRecord & { userId: string }) | null {
    const r = this.db
      .prepare('SELECT * FROM share_links WHERE token = ? AND revoked = 0')
      .get(token) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      userId: String(r.user_id),
      token: String(r.token),
      role: String(r.role) as ShareRole,
      allowCheckoff: Number(r.allow_checkoff) === 1,
      label: String(r.label || ''),
      revoked: false,
      createdAt: String(r.created_at),
    };
  }

  ensureDefaultShareToken(userId: string, role: ShareRole = 'household'): string {
    const existing = this.listShareLinks(userId).find((l) => l.role === role);
    if (existing) return existing.token;
    return this.createShareLink(userId, role, true, role === 'mover' ? 'Mover Crew Link' : 'QR Label Peek Link').token;
  }

  getGuestSharePayload(token: string): {
    role: ShareRole;
    allowCheckoff: boolean;
    label: string;
    moveTitle: string;
    moveDate: string | null;
    ownerUsername: string;
    boxes: Array<MoverBoxView | BoxRecord>;
  } | null {
    const link = this.getActiveShareLinkByToken(token);
    if (!link) return null;
    const owner = this.getUserById(link.userId);
    if (!owner) return null;
    const allBoxes = this.listBoxes(link.userId);

    // CRITICAL role-scoping: mover scope strictly hides private item lists, notes, storageUnit & photos!
    const boxes: Array<MoverBoxView | BoxRecord> =
      link.role === 'mover'
        ? allBoxes.map((b) => ({
            id: b.id,
            boxCode: b.boxCode,
            room: b.room,
            priorities: b.priorities,
            isHeavy: b.isHeavy,
            status: b.status,
            updatedAt: b.updatedAt,
          }))
        : allBoxes;

    return {
      role: link.role,
      allowCheckoff: link.allowCheckoff,
      label: link.label,
      moveTitle: owner.moveTitle,
      moveDate: owner.moveDate,
      ownerUsername: owner.piUsername,
      boxes,
    };
  }

  getPeekBox(token: string, boxCode: string): { role: ShareRole; moveTitle: string; box: MoverBoxView | BoxRecord } | null {
    const link = this.getActiveShareLinkByToken(token);
    if (!link) return null;
    const owner = this.getUserById(link.userId);
    if (!owner) return null;
    const row = this.db
      .prepare('SELECT * FROM boxes WHERE user_id = ? AND UPPER(box_code) = UPPER(?)')
      .get(link.userId, boxCode) as Record<string, unknown> | undefined;
    if (!row) return null;
    const full = this.mapBox(row);
    const box: MoverBoxView | BoxRecord =
      link.role === 'mover'
        ? {
            id: full.id,
            boxCode: full.boxCode,
            room: full.room,
            priorities: full.priorities,
            isHeavy: full.isHeavy,
            status: full.status,
            updatedAt: full.updatedAt,
          }
        : full;
    return { role: link.role, moveTitle: owner.moveTitle, box };
  }

  updateBoxStatusViaShare(token: string, boxId: string, status: BoxStatus): MoverBoxView | BoxRecord | null {
    const link = this.getActiveShareLinkByToken(token);
    if (!link || !link.allowCheckoff) return null;
    const updated = this.updateBox(link.userId, boxId, { status });
    if (!updated) return null;
    if (link.role === 'mover') {
      return {
        id: updated.id,
        boxCode: updated.boxCode,
        room: updated.room,
        priorities: updated.priorities,
        isHeavy: updated.isHeavy,
        status: updated.status,
        updatedAt: updated.updatedAt,
      };
    }
    return updated;
  }

  private mapProof(r: Record<string, unknown>): ConditionProofRecord {
    const preKey = r.pre_photo_key ? String(r.pre_photo_key) : null;
    const postKey = r.post_photo_key ? String(r.post_photo_key) : null;
    return {
      id: String(r.id),
      boxCode: String(r.box_code || ''),
      itemName: String(r.item_name),
      declaredValuePi: Number(r.declared_value_pi || 0),
      preNotes: String(r.pre_notes || ''),
      prePhotoKey: preKey,
      prePhotoUrl: preKey ? `/api/photos/${preKey}` : null,
      prePhotoSha256: String(r.pre_photo_sha256),
      preCapturedAt: String(r.pre_captured_at),
      damaged: Number(r.damaged) === 1,
      postNotes: String(r.post_notes || ''),
      postPhotoKey: postKey,
      postPhotoUrl: postKey ? `/api/photos/${postKey}` : null,
      postPhotoSha256: r.post_photo_sha256 ? String(r.post_photo_sha256) : null,
      postCapturedAt: r.post_captured_at ? String(r.post_captured_at) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  listConditionProofs(userId: string): ConditionProofRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM condition_proofs WHERE user_id = ? ORDER BY created_at DESC')
      .all(userId) as Record<string, unknown>[];
    return rows.map((r) => this.mapProof(r));
  }

  createConditionProof(
    userId: string,
    input: {
      boxCode?: string;
      itemName: string;
      declaredValuePi: number;
      preNotes?: string;
      prePhotoKey?: string | null;
      prePhotoSha256: string;
    },
  ): ConditionProofRecord {
    const now = new Date().toISOString();
    const id = 'prf_' + crypto.randomUUID().replace(/-/g, '').slice(0, 14);
    const cleanKey = input.prePhotoKey && /^p_[a-f0-9]{32}\.(jpg|png|webp)$/.test(input.prePhotoKey) ? input.prePhotoKey : null;
    this.db
      .prepare(
        `INSERT INTO condition_proofs (id, user_id, box_code, item_name, declared_value_pi, pre_notes, pre_photo_key, pre_photo_sha256, pre_captured_at, damaged, post_notes, post_photo_key, post_photo_sha256, post_captured_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', NULL, NULL, NULL, ?, ?)`,
      )
      .run(
        id,
        userId,
        (input.boxCode || '').trim().toUpperCase().slice(0, 24),
        input.itemName.trim().slice(0, 120),
        Math.max(0, Number(input.declaredValuePi) || 0),
        (input.preNotes || '').trim().slice(0, 500),
        cleanKey,
        input.prePhotoSha256,
        now,
        now,
        now,
      );
    const row = this.db.prepare('SELECT * FROM condition_proofs WHERE id = ?').get(id) as Record<string, unknown>;
    return this.mapProof(row);
  }

  logPostMoveDamage(
    userId: string,
    proofId: string,
    input: { postNotes: string; postPhotoKey?: string | null; postPhotoSha256?: string | null },
  ): ConditionProofRecord | null {
    const existing = this.db
      .prepare('SELECT * FROM condition_proofs WHERE id = ? AND user_id = ?')
      .get(proofId, userId) as Record<string, unknown> | undefined;
    if (!existing) return null;
    const now = new Date().toISOString();
    const cleanKey = input.postPhotoKey && /^p_[a-f0-9]{32}\.(jpg|png|webp)$/.test(input.postPhotoKey) ? input.postPhotoKey : null;
    const cleanSha = input.postPhotoSha256 && /^[a-f0-9]{64}$/.test(input.postPhotoSha256) ? input.postPhotoSha256 : null;
    this.db
      .prepare(
        `UPDATE condition_proofs
         SET damaged = 1, post_notes = ?, post_photo_key = ?, post_photo_sha256 = ?, post_captured_at = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
      )
      .run(input.postNotes.trim().slice(0, 500), cleanKey, cleanSha, now, now, proofId, userId);
    const updated = this.db.prepare('SELECT * FROM condition_proofs WHERE id = ?').get(proofId) as Record<string, unknown>;
    return this.mapProof(updated);
  }

  listChecklist(userId: string): ChecklistItemRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM checklist_items WHERE user_id = ? ORDER BY days_before DESC, created_at ASC')
      .all(userId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      milestone: String(r.milestone),
      daysBefore: Number(r.days_before),
      title: String(r.title),
      category: String(r.category || 'general'),
      completed: Number(r.completed) === 1,
      completedAt: r.completed_at ? String(r.completed_at) : null,
    }));
  }

  toggleChecklistItem(userId: string, itemId: string, completed: boolean): ChecklistItemRecord | null {
    const now = completed ? new Date().toISOString() : null;
    const info = this.db
      .prepare('UPDATE checklist_items SET completed = ?, completed_at = ? WHERE id = ? AND user_id = ?')
      .run(completed ? 1 : 0, now, itemId, userId);
    if (Number(info.changes) === 0) return null;
    const r = this.db.prepare('SELECT * FROM checklist_items WHERE id = ?').get(itemId) as Record<string, unknown>;
    return {
      id: String(r.id),
      milestone: String(r.milestone),
      daysBefore: Number(r.days_before),
      title: String(r.title),
      category: String(r.category || 'general'),
      completed: Number(r.completed) === 1,
      completedAt: r.completed_at ? String(r.completed_at) : null,
    };
  }

  listDeclutter(userId: string): DeclutterItemRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM declutter_items WHERE user_id = ? ORDER BY created_at DESC')
      .all(userId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      room: String(r.room) as RoomName,
      estimatedPi: Number(r.estimated_pi || 0),
      status: String(r.status) as DeclutterItemRecord['status'],
      createdAt: String(r.created_at),
    }));
  }

  createDeclutterItem(userId: string, input: { title: string; room: RoomName; estimatedPi: number }): DeclutterItemRecord {
    const now = new Date().toISOString();
    const id = 'dcl_' + crypto.randomUUID().replace(/-/g, '').slice(0, 14);
    this.db
      .prepare('INSERT INTO declutter_items (id, user_id, title, room, estimated_pi, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, userId, input.title.trim().slice(0, 120), input.room, Math.max(0, Number(input.estimatedPi) || 0), 'to_sell', now);
    return { id, title: input.title.trim().slice(0, 120), room: input.room, estimatedPi: Math.max(0, Number(input.estimatedPi) || 0), status: 'to_sell', createdAt: now };
  }

  updateDeclutterStatus(userId: string, itemId: string, status: DeclutterItemRecord['status']): DeclutterItemRecord | null {
    const info = this.db
      .prepare('UPDATE declutter_items SET status = ? WHERE id = ? AND user_id = ?')
      .run(status, itemId, userId);
    if (Number(info.changes) === 0) return null;
    const r = this.db.prepare('SELECT * FROM declutter_items WHERE id = ?').get(itemId) as Record<string, unknown>;
    return {
      id: String(r.id),
      title: String(r.title),
      room: String(r.room) as RoomName,
      estimatedPi: Number(r.estimated_pi || 0),
      status: String(r.status) as DeclutterItemRecord['status'],
      createdAt: String(r.created_at),
    };
  }

  getPassOrderByPaymentId(paymentId: string): {
    id: string;
    userId: string;
    tier: PassTierId;
    piAmount: number;
    status: string;
    txid: string | null;
  } | null {
    const row = this.db.prepare('SELECT * FROM pass_orders WHERE payment_id = ?').get(paymentId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      userId: String(row.user_id),
      tier: String(row.tier) as PassTierId,
      piAmount: Number(row.pi_amount),
      status: String(row.status),
      txid: row.txid ? String(row.txid) : null,
    };
  }

  isTxidUsed(txid: string): boolean {
    const row = this.db.prepare('SELECT id FROM pass_orders WHERE txid = ?').get(txid) as { id: string } | undefined;
    return Boolean(row);
  }

  insertApprovedPassOrder(args: {
    userId: string;
    tier: PassTierId;
    usdAmount: number;
    piAmount: number;
    piUsdRate: number;
    paymentId: string;
  }): boolean {
    const now = new Date().toISOString();
    const id = 'ord_' + crypto.randomUUID().replace(/-/g, '').slice(0, 14);
    try {
      this.db
        .prepare(
          `INSERT INTO pass_orders (id, user_id, tier, usd_amount, pi_amount, pi_usd_rate, payment_id, txid, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'approved', ?, ?)`,
        )
        .run(id, args.userId, args.tier, args.usdAmount, args.piAmount, args.piUsdRate, args.paymentId, now, now);
      return true;
    } catch {
      return false;
    }
  }

  completePassOrder(paymentId: string, txid: string, userId: string, tier: PassTierId): void {
    const now = new Date().toISOString();
    this.db
      .prepare("UPDATE pass_orders SET status = 'completed', txid = ?, updated_at = ? WHERE payment_id = ? AND user_id = ?")
      .run(txid, now, paymentId, userId);
    this.db
      .prepare('UPDATE users SET pass_tier = ?, pass_unlocked_at = ?, updated_at = ? WHERE id = ?')
      .run(tier, now, now, userId);
  }

  recordPassOrder(args: {
    userId: string;
    tier: PassTierId;
    usdAmount: number;
    piAmount: number;
    piUsdRate: number;
    paymentId: string;
    status: 'approved' | 'completed';
    txid?: string;
  }) {
    const now = new Date().toISOString();
    const existing = this.db
      .prepare('SELECT id FROM pass_orders WHERE payment_id = ?')
      .get(args.paymentId) as { id: string } | undefined;

    if (existing) {
      this.db
        .prepare('UPDATE pass_orders SET status = ?, txid = COALESCE(?, txid), updated_at = ? WHERE id = ?')
        .run(args.status, args.txid ?? null, now, existing.id);
    } else {
      const id = 'ord_' + crypto.randomUUID().replace(/-/g, '').slice(0, 14);
      this.db
        .prepare(
          `INSERT INTO pass_orders (id, user_id, tier, usd_amount, pi_amount, pi_usd_rate, payment_id, txid, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, args.userId, args.tier, args.usdAmount, args.piAmount, args.piUsdRate, args.paymentId, args.txid ?? null, args.status, now, now);
    }

    if (args.status === 'completed') {
      this.db
        .prepare('UPDATE users SET pass_tier = ?, pass_unlocked_at = ?, updated_at = ? WHERE id = ?')
        .run(args.tier, now, now, args.userId);
    }
  }
}
