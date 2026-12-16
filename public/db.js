/**
 * Zero Waste Food Network — Database & Privacy Layer
 * Uses IndexedDB as the primary persistent database with an automatic
 * localStorage fallback so it works reliably across all browsers and contexts.
 */

const DB_NAME = 'zero_waste_food_network_v1';
const DB_VERSION = 3;
const FALLBACK_KEY = 'zwfn_fallback_db_v1';
const SESSION_KEY = 'zwfn_active_session_user_id';

const STORES = ['users', 'listings', 'requests', 'messages', 'otps', 'audit_logs', 'reports'];

function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function nowIso() {
  return new Date().toISOString();
}

function simpleHash(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `h_${(hash >>> 0).toString(16)}`;
}

function normalizePhone(phone) {
  const cleaned = String(phone || '').trim();
  const digits = cleaned.replace(/[^\d+]/g, '');
  return digits;
}

class LocalFallbackDriver {
  constructor() {
    this.data = this._load();
  }

  _load() {
    try {
      const raw = localStorage.getItem(FALLBACK_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        for (const s of STORES) {
          if (!Array.isArray(parsed[s])) parsed[s] = [];
        }
        return parsed;
      }
    } catch {
      // Ignore storage errors and return empty structure
    }
    return { users: [], listings: [], requests: [], messages: [], otps: [], audit_logs: [], reports: [] };
  }

  _save() {
    try {
      localStorage.setItem(FALLBACK_KEY, JSON.stringify(this.data));
    } catch {
      // Ignore quota errors
    }
  }

  async getAll(store) {
    return structuredClone(this.data[store] || []);
  }

  async get(store, id) {
    const found = (this.data[store] || []).find((item) => item.id === id);
    return found ? structuredClone(found) : null;
  }

  async put(store, record) {
    const list = this.data[store] || [];
    const idx = list.findIndex((item) => item.id === record.id);
    const copy = structuredClone(record);
    if (idx >= 0) {
      list[idx] = copy;
    } else {
      list.push(copy);
    }
    this.data[store] = list;
    this._save();
    return structuredClone(copy);
  }

  async delete(store, id) {
    this.data[store] = (this.data[store] || []).filter((item) => item.id !== id);
    this._save();
  }

  async clearAll() {
    this.data = { users: [], listings: [], requests: [], messages: [], otps: [], audit_logs: [], reports: [] };
    this._save();
  }
}

class IndexedDbDriver {
  constructor() {
    this.db = null;
  }

  async open() {
    if (this.db) return this.db;
    if (typeof indexedDB === 'undefined') {
      throw new Error('IndexedDB unavailable');
    }
    this.db = await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('IndexedDB open timed out'));
        }
      }, 1200);

      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        for (const store of STORES) {
          if (!db.objectStoreNames.contains(store)) {
            db.createObjectStore(store, { keyPath: 'id' });
          }
        }
      };
      req.onblocked = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error('IndexedDB upgrade blocked by another open tab'));
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          if (this.db === db) this.db = null;
        };
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(db);
        } else {
          db.close();
        }
      };
      req.onerror = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(req.error || new Error('Failed to open IndexedDB'));
        }
      };
    });
    return this.db;
  }

  async getAll(store) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, 'readonly');
      const req = tx.objectStore(store).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  async get(store, id) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, 'readonly');
      const req = tx.objectStore(store).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async put(store, record) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      const req = tx.objectStore(store).put(record);
      req.onsuccess = () => resolve(structuredClone(record));
      req.onerror = () => reject(req.error);
    });
  }

  async delete(store, id) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      const req = tx.objectStore(store).delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  async clearAll() {
    const db = await this.open();
    for (const store of STORES) {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite');
        const req = tx.objectStore(store).clear();
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    }
  }
}

function buildInitialAuditLogs() {
  return [
    {
      id: 'aud_init_1',
      actorId: 'system',
      actorName: 'System Policy',
      action: 'network_policy_enabled',
      targetType: 'system',
      targetId: 'otp_gate',
      reason: 'Donor OTP phone confirmation required before publishing food listings.',
      createdAt: nowIso()
    },
    {
      id: 'aud_init_2',
      actorId: 'system',
      actorName: 'System Policy',
      action: 'privacy_rule_active',
      targetType: 'system',
      targetId: 'pickup_masking',
      reason: 'Exact pickup addresses and phone numbers masked until donor approves a request.',
      createdAt: nowIso()
    }
  ];
}

class FoodNetworkDatabase {
  constructor() {
    this.driver = new IndexedDbDriver();
    this.storageMode = 'IndexedDB';
    this.isRemote = false;
  }

  async init() {
    if (typeof fetch === 'function' && (location.protocol === 'http:' || location.protocol === 'https:')) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 1800);
        const res = await fetch('/api/snapshot', {
          credentials: 'same-origin',
          signal: controller.signal
        });
        clearTimeout(timer);
        if (res.ok) {
          const data = await res.json();
          if (data && data.snapshot) {
            const remote = new RemoteApiDatabase(data);
            window.FoodNetworkDB = remote;
            return remote;
          }
        }
      } catch {
        // Static-only host or offline: use local IndexedDB/localStorage engine
      }
    }

    try {
      await this.driver.open();
    } catch {
      this.driver = new LocalFallbackDriver();
      this.storageMode = 'LocalStorage Fallback';
    }

    // Purge legacy seeded demo records from earlier versions if present
    const DEMO_USER_IDS = new Set([
      'usr_donor_household',
      'usr_donor_community',
      'usr_donor_org',
      'usr_donor_unverified',
      'usr_ngo_hope',
      'usr_ngo_mutual',
      'usr_admin'
    ]);
    const DEMO_LISTING_IDS = new Set([
      'lst_potluck_rice',
      'lst_garden_produce',
      'lst_bakery_loaves',
      'lst_dry_pantry'
    ]);
    const DEMO_REQ_IDS = new Set([
      'req_harbor_produce',
      'req_harbor_pantry',
      'req_oakwood_bread'
    ]);
    const DEMO_MSG_IDS = new Set(['msg_1', 'msg_2']);

    try {
      if (!localStorage.getItem('zwfn_demo_purged_v1')) {
        const [users, listings, requests, messages] = await Promise.all([
          this.driver.getAll('users'),
          this.driver.getAll('listings'),
          this.driver.getAll('requests'),
          this.driver.getAll('messages')
        ]);
        for (const u of users) {
          if (DEMO_USER_IDS.has(u.id)) await this.driver.delete('users', u.id);
        }
        for (const l of listings) {
          if (DEMO_LISTING_IDS.has(l.id)) await this.driver.delete('listings', l.id);
        }
        for (const r of requests) {
          if (DEMO_REQ_IDS.has(r.id)) await this.driver.delete('requests', r.id);
        }
        for (const m of messages) {
          if (DEMO_MSG_IDS.has(m.id)) await this.driver.delete('messages', m.id);
        }
        const cur = this.getSessionUserId();
        if (cur && DEMO_USER_IDS.has(cur)) {
          this.setSessionUserId(null);
        }
        localStorage.setItem('zwfn_demo_purged_v1', '1');
      }
    } catch {
      // Ignore cleanup storage errors
    }

    const existingLogs = await this.driver.getAll('audit_logs');
    if (existingLogs.length === 0) {
      for (const entry of buildInitialAuditLogs()) {
        await this.driver.put('audit_logs', entry);
      }
    }
  }

  getSessionUserId() {
    try {
      return localStorage.getItem(SESSION_KEY) || null;
    } catch {
      return null;
    }
  }

  setSessionUserId(userId) {
    try {
      if (userId) {
        localStorage.setItem(SESSION_KEY, userId);
      } else {
        localStorage.removeItem(SESSION_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  }

  async getCurrentUser() {
    const id = this.getSessionUserId();
    if (!id) return null;
    return this.driver.get('users', id);
  }

  async listUsers() {
    return this.driver.getAll('users');
  }

  async registerUser({ name, role, donorKind, phone, orgNote, neighborhood, password }) {
    const cleanPhone = normalizePhone(phone);
    if (!name || !name.trim()) throw new Error('Display name is required.');
    if (!cleanPhone || cleanPhone.length < 7) throw new Error('Please enter a valid phone number.');
    if (!password || password.length < 4) throw new Error('Password must be at least 4 characters.');

    const users = await this.driver.getAll('users');
    const duplicate = users.find((u) => normalizePhone(u.phone) === cleanPhone);
    if (duplicate) {
      throw new Error('An account with this phone number already exists. Please sign in instead.');
    }

    const user = {
      id: uid('usr'),
      name: name.trim(),
      role: role === 'recipient' ? 'recipient' : 'donor',
      donorKind: donorKind || (role === 'recipient' ? 'ngo' : 'household'),
      phone: phone.trim(),
      phoneVerified: false,
      phoneVerifiedAt: null,
      orgNote: (orgNote || '').trim(),
      neighborhood: (neighborhood || '').trim() || 'Local community',
      accountStatus: 'active',
      passwordHash: simpleHash(password),
      createdAt: nowIso()
    };

    await this.driver.put('users', user);
    this.setSessionUserId(user.id);
    return user;
  }

  async loginWithPhone({ phone, password }) {
    const cleanPhone = normalizePhone(phone);
    const users = await this.driver.getAll('users');
    const user = users.find((u) => normalizePhone(u.phone) === cleanPhone);
    if (!user) throw new Error('No account found for that phone number.');
    if (user.passwordHash !== simpleHash(password)) {
      throw new Error('Incorrect password.');
    }
    this.setSessionUserId(user.id);
    return user;
  }

  async setupInitialAdmin({ name, phone, password }) {
    const users = await this.driver.getAll('users');
    if (users.some((u) => u.role === 'admin')) {
      throw new Error('A coordinator account already exists. Please sign in instead.');
    }
    const cleanPhone = normalizePhone(phone);
    if (!name || !name.trim()) throw new Error('Coordinator name is required.');
    if (!cleanPhone || cleanPhone.length < 7) throw new Error('Please enter a valid phone number.');
    if (!password || password.length < 6) throw new Error('Admin password must be at least 6 characters.');
    if (users.some((u) => normalizePhone(u.phone) === cleanPhone)) {
      throw new Error('That phone number is already registered.');
    }

    const admin = {
      id: uid('usr_adm'),
      name: name.trim(),
      role: 'admin',
      donorKind: 'admin',
      phone: phone.trim(),
      phoneVerified: true,
      phoneVerifiedAt: nowIso(),
      orgNote: 'Zero Waste Food Network coordinator',
      neighborhood: 'Network Operations',
      accountStatus: 'active',
      passwordHash: simpleHash(password),
      createdAt: nowIso()
    };
    await this.driver.put('users', admin);
    this.setSessionUserId(admin.id);
    return admin;
  }

  logout() {
    this.setSessionUserId(null);
  }

  async updateProfile(userId, { name, donorKind, orgNote, neighborhood, phone }) {
    const user = await this.driver.get('users', userId);
    if (!user) throw new Error('User not found.');

    const nextPhone = phone !== undefined ? phone.trim() : user.phone;
    const phoneChanged = normalizePhone(nextPhone) !== normalizePhone(user.phone);

    if (phoneChanged) {
      const allUsers = await this.driver.getAll('users');
      const conflict = allUsers.find(
        (u) => u.id !== userId && normalizePhone(u.phone) === normalizePhone(nextPhone)
      );
      if (conflict) throw new Error('That phone number is already used by another account.');
    }

    const updated = {
      ...user,
      name: name !== undefined ? name.trim() || user.name : user.name,
      donorKind: donorKind || user.donorKind,
      orgNote: orgNote !== undefined ? orgNote.trim() : user.orgNote,
      neighborhood: neighborhood !== undefined ? neighborhood.trim() : user.neighborhood,
      phone: nextPhone,
      phoneVerified: phoneChanged ? false : user.phoneVerified,
      phoneVerifiedAt: phoneChanged ? null : user.phoneVerifiedAt
    };

    await this.driver.put('users', updated);
    return updated;
  }

  async requestOtp(userId, phoneInput) {
    const user = await this.driver.get('users', userId);
    if (!user) throw new Error('Sign in first to confirm your phone number.');
    const targetPhone = (phoneInput || user.phone || '').trim();
    const cleanPhone = normalizePhone(targetPhone);
    if (!cleanPhone || cleanPhone.length < 7) {
      throw new Error('Enter a valid phone number before requesting a code.');
    }

    if (normalizePhone(user.phone) !== cleanPhone) {
      await this.updateProfile(userId, { phone: targetPhone });
    }

    const code = String(Math.floor(100000 + Math.random() * 900000));
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    const record = {
      id: `otp_${userId}`,
      userId,
      phone: targetPhone,
      normalizedPhone: cleanPhone,
      code,
      expiresAt,
      createdAt: nowIso()
    };
    await this.driver.put('otps', record);
    return record;
  }

  async verifyOtp(userId, codeInput) {
    const user = await this.driver.get('users', userId);
    if (!user) throw new Error('User not found.');
    const record = await this.driver.get('otps', `otp_${userId}`);
    if (!record) throw new Error('No active verification code. Request a new code first.');
    if (Date.now() > new Date(record.expiresAt).getTime()) {
      throw new Error('That one-time code has expired. Please request a new one.');
    }
    if (String(codeInput || '').trim() !== record.code) {
      throw new Error('The 6-digit code does not match. Please check and try again.');
    }

    const updated = {
      ...user,
      phone: record.phone,
      phoneVerified: true,
      phoneVerifiedAt: nowIso()
    };
    await this.driver.put('users', updated);
    await this.driver.delete('otps', record.id);
    return updated;
  }

  async createListing(donorId, payload) {
    const donor = await this.driver.get('users', donorId);
    if (!donor) throw new Error('Sign in as a donor to post food.');
    if (donor.accountStatus === 'suspended') {
      throw new Error('This account is suspended by a network coordinator.');
    }
    if (donor.role !== 'donor') throw new Error('Switch to a donor account to post surplus food.');
    if (!donor.phoneVerified) {
      throw new Error('Confirm your phone number with a one-time code before posting food.');
    }

    const quantityCount = Number(payload.quantityCount);
    const titleTrimmed = (payload.title || '').trim();
    if (!titleTrimmed) throw new Error('Food title is required.');
    if (titleTrimmed.length < 4) throw new Error('Please enter a descriptive food title (at least 4 characters).');
    if (!Number.isFinite(quantityCount) || quantityCount <= 0 || quantityCount > 500) {
      throw new Error('Quantity must be between 1 and 500.');
    }
    if (donor.donorKind === 'household' && quantityCount > 80 && (payload.safetyNote || '').trim().length < 20) {
      throw new Error('For household batches over 80 portions, please include a detailed handling note (at least 20 characters).');
    }
    if (!payload.area?.trim()) throw new Error('General area / neighborhood is required.');
    if (!payload.exactAddress?.trim()) {
      throw new Error('Exact pickup address is required (it stays hidden until you approve a request).');
    }
    if (!payload.safetyAttested) {
      throw new Error('Confirm the food availability and safety attestation before publishing.');
    }
    if (!payload.photoDataUrl || !String(payload.photoDataUrl).startsWith('data:image/')) {
      throw new Error('Attach a real photo of the surplus food to help prevent fake postings.');
    }

    const todayStr = new Date().toISOString().slice(0, 10);
    const pickupDate = payload.pickupDate || todayStr;
    const startTime = payload.startTime || '16:00';
    const endTime = payload.endTime || '19:00';
    if (pickupDate < todayStr) {
      throw new Error('Pickup date cannot be in the past.');
    }
    if (endTime <= startTime) {
      throw new Error('Pickup end time must be later than start time.');
    }

    const allListings = await this.driver.getAll('listings');
    const activeByDonor = allListings.filter(
      (l) =>
        l.donorId === donorId &&
        (l.status === 'available' || l.status === 'reserved' || l.status === 'under_review')
    );
    if (activeByDonor.length >= 5) {
      throw new Error('Active listing limit reached (max 5 open listings per donor). Close or complete older ones first.');
    }
    const duplicate = activeByDonor.find(
      (l) =>
        l.title.trim().toLowerCase() === titleTrimmed.toLowerCase() &&
        l.pickupWindow?.date === pickupDate
    );
    if (duplicate) {
      throw new Error('Duplicate posting blocked: you already have an active listing with this title for the same date.');
    }

    const listing = {
      id: uid('lst'),
      donorId,
      title: titleTrimmed,
      description: (payload.description || '').trim(),
      category: payload.category || 'Prepared Meals',
      quantityCount,
      remainingCount: quantityCount,
      quantityUnit: (payload.quantityUnit || 'servings').trim(),
      photoDataUrl: payload.photoDataUrl,
      photoSource: payload.photoSource || 'file_upload',
      photoAttachedAt: nowIso(),
      safetyAttested: true,
      handling: {
        storage: payload.storage || 'Refrigerated',
        allergens: (payload.allergens || 'None specified').trim(),
        dietary: Array.isArray(payload.dietary) ? payload.dietary : [],
        safetyNote: (payload.safetyNote || '').trim(),
        bestBefore: (payload.bestBefore || '').trim()
      },
      pickupWindow: {
        date: pickupDate,
        startTime,
        endTime
      },
      area: payload.area.trim(),
      exactAddress: payload.exactAddress.trim(),
      pickupInstructions: (payload.pickupInstructions || '').trim(),
      status: 'available',
      createdAt: nowIso()
    };

    await this.driver.put('listings', listing);
    return listing;
  }

  async cancelListing(listingId, actorId) {
    const listing = await this.driver.get('listings', listingId);
    if (!listing) throw new Error('Listing not found.');
    if (listing.donorId !== actorId) throw new Error('Only the donor can cancel this listing.');

    listing.status = 'cancelled';
    listing.remainingCount = 0;
    await this.driver.put('listings', listing);

    const requests = await this.driver.getAll('requests');
    for (const req of requests) {
      if (req.listingId === listingId && (req.status === 'pending' || req.status === 'approved')) {
        req.status = 'cancelled';
        req.donorResponseNote = req.donorResponseNote || 'Listing was closed by the donor.';
        req.updatedAt = nowIso();
        await this.driver.put('requests', req);
      }
    }
    return listing;
  }

  async createRequest(recipientId, { listingId, requestedCount, proposedArrival, pickupNote }) {
    const recipient = await this.driver.get('users', recipientId);
    if (!recipient) throw new Error('Please sign in to request food.');
    if (recipient.accountStatus === 'suspended') {
      throw new Error('This account is suspended by a network coordinator.');
    }
    if (recipient.role !== 'recipient') {
      throw new Error('Only NGO or community group accounts can request food.');
    }

    const listing = await this.driver.get('listings', listingId);
    if (!listing) throw new Error('Food listing not found.');
    if (listing.status !== 'available' || listing.remainingCount <= 0) {
      throw new Error('This listing is no longer available for new requests.');
    }

    const qty = Number(requestedCount);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new Error('Enter a valid quantity to request.');
    }
    if (qty > listing.remainingCount) {
      throw new Error(`Only ${listing.remainingCount} ${listing.quantityUnit} remaining.`);
    }

    const requests = await this.driver.getAll('requests');
    const activeExisting = requests.find(
      (r) =>
        r.listingId === listingId &&
        r.recipientId === recipientId &&
        (r.status === 'pending' || r.status === 'approved')
    );
    if (activeExisting) {
      throw new Error('Your group already has an active request on this listing.');
    }

    const req = {
      id: uid('req'),
      listingId,
      recipientId,
      requestedCount: qty,
      proposedArrival: (proposedArrival || '').trim(),
      pickupNote: (pickupNote || '').trim(),
      status: 'pending',
      donorResponseNote: '',
      createdAt: nowIso(),
      updatedAt: nowIso()
    };

    await this.driver.put('requests', req);
    return req;
  }

  async respondToRequest(requestId, donorId, { action, responseNote }) {
    const donor = await this.driver.get('users', donorId);
    if (donor?.accountStatus === 'suspended') {
      throw new Error('This account is suspended by a network coordinator.');
    }
    const req = await this.driver.get('requests', requestId);
    if (!req) throw new Error('Request not found.');
    const listing = await this.driver.get('listings', req.listingId);
    if (!listing || listing.donorId !== donorId) {
      throw new Error('Only the donor who posted this food can respond.');
    }
    if (req.status !== 'pending') {
      throw new Error('Only pending requests can be approved or declined.');
    }

    if (action === 'approve') {
      if (req.requestedCount > listing.remainingCount) {
        throw new Error(
          `Cannot approve ${req.requestedCount} ${listing.quantityUnit}; only ${listing.remainingCount} left.`
        );
      }
      listing.remainingCount -= req.requestedCount;
      if (listing.remainingCount <= 0) {
        listing.remainingCount = 0;
        listing.status = 'reserved';
      }
      req.status = 'approved';
      req.handoverPin = String(Math.floor(1000 + Math.random() * 9000));
      req.handoverVerified = false;
      req.donorResponseNote = (responseNote || '').trim();
      req.updatedAt = nowIso();
      await this.driver.put('listings', listing);
      await this.driver.put('requests', req);
      return req;
    }

    if (action === 'decline') {
      req.status = 'declined';
      req.donorResponseNote = (responseNote || '').trim();
      req.updatedAt = nowIso();
      await this.driver.put('requests', req);
      return req;
    }

    throw new Error('Invalid action.');
  }

  async markRequestCompleted(requestId, actorId, handoverPinInput = '') {
    const req = await this.driver.get('requests', requestId);
    if (!req) throw new Error('Request not found.');
    const listing = await this.driver.get('listings', req.listingId);
    if (!listing) throw new Error('Listing not found.');

    const isDonor = listing.donorId === actorId;
    const isApprovedRecipient = req.recipientId === actorId;
    if (!isDonor && !isApprovedRecipient) {
      throw new Error('Not authorized to complete this pickup.');
    }
    if (req.status !== 'approved') {
      throw new Error('Only approved pickups can be marked as completed.');
    }

    if (isApprovedRecipient && req.handoverPin) {
      const cleanPin = String(handoverPinInput || '').trim();
      if (!cleanPin) {
        throw new Error('Enter the 4-digit handover PIN given by the donor at pickup.');
      }
      if (cleanPin !== req.handoverPin) {
        throw new Error('Incorrect 4-digit handover PIN. Ask the donor at pickup to confirm the code.');
      }
    }

    req.status = 'completed';
    req.handoverVerified = true;
    req.completedBy = actorId;
    req.updatedAt = nowIso();
    await this.driver.put('requests', req);

    const allReqs = await this.driver.getAll('requests');
    const siblingRequests = allReqs.filter((r) => r.listingId === listing.id);
    const hasOpenApproved = siblingRequests.some((r) => r.status === 'approved');
    if (listing.remainingCount <= 0 && !hasOpenApproved) {
      listing.status = 'picked_up';
      await this.driver.put('listings', listing);
    }

    return req;
  }

  async cancelRequestByRecipient(requestId, recipientId) {
    const req = await this.driver.get('requests', requestId);
    if (!req) throw new Error('Request not found.');
    if (req.recipientId !== recipientId) throw new Error('Not authorized.');
    if (req.status !== 'pending' && req.status !== 'approved') {
      throw new Error('Cannot cancel this request in its current state.');
    }

    const wasApproved = req.status === 'approved';
    req.status = 'cancelled';
    req.updatedAt = nowIso();
    await this.driver.put('requests', req);

    if (wasApproved) {
      const listing = await this.driver.get('listings', req.listingId);
      if (listing && listing.status !== 'cancelled' && listing.status !== 'picked_up') {
        listing.remainingCount = Math.min(
          listing.quantityCount,
          listing.remainingCount + req.requestedCount
        );
        if (listing.remainingCount > 0) {
          listing.status = 'available';
        }
        await this.driver.put('listings', listing);
      }
    }
    return req;
  }

  async addCoordinationMessage(requestId, senderId, text) {
    const cleanText = String(text || '').trim();
    if (!cleanText) throw new Error('Message cannot be empty.');
    const req = await this.driver.get('requests', requestId);
    if (!req) throw new Error('Request not found.');
    if (req.status !== 'approved' && req.status !== 'completed') {
      throw new Error('Coordination messages unlock once a request is approved.');
    }
    const listing = await this.driver.get('listings', req.listingId);
    if (!listing || (listing.donorId !== senderId && req.recipientId !== senderId)) {
      throw new Error('Only the donor and approved recipient can message here.');
    }

    const msg = {
      id: uid('msg'),
      requestId,
      senderId,
      text: cleanText,
      createdAt: nowIso()
    };
    await this.driver.put('messages', msg);
    return msg;
  }

  _maskPhone(phone) {
    const str = String(phone || '').trim();
    if (str.length <= 4) return '••••';
    return `••• ••• ${str.slice(-4)}`;
  }

  async _requireAdmin(adminId) {
    const actor = await this.driver.get('users', adminId);
    if (!actor || actor.role !== 'admin') {
      throw new Error('Admin privileges required for this action.');
    }
    return actor;
  }

  async _writeAudit(actor, action, targetType, targetId, reason) {
    const entry = {
      id: uid('aud'),
      actorId: actor.id,
      actorName: actor.name,
      action,
      targetType,
      targetId,
      reason: String(reason || '').trim() || 'No reason provided',
      createdAt: nowIso()
    };
    await this.driver.put('audit_logs', entry);
    return entry;
  }

  async adminSetAccountStatus(adminId, targetUserId, { status, reason }) {
    const actor = await this._requireAdmin(adminId);
    if (targetUserId === actor.id) {
      throw new Error('You cannot suspend your own active admin account.');
    }
    const target = await this.driver.get('users', targetUserId);
    if (!target) throw new Error('User account not found.');
    if (status !== 'active' && status !== 'suspended') {
      throw new Error('Invalid account status.');
    }

    const updated = { ...target, accountStatus: status };
    await this.driver.put('users', updated);
    await this._writeAudit(
      actor,
      status === 'suspended' ? 'account_suspended' : 'account_reactivated',
      'user',
      target.id,
      `${target.name}: ${reason || (status === 'suspended' ? 'Suspended by coordinator' : 'Reactivated by coordinator')}`
    );
    return updated;
  }

  async adminModerateListing(adminId, listingId, { action, reason }) {
    const actor = await this._requireAdmin(adminId);
    const listing = await this.driver.get('listings', listingId);
    if (!listing) throw new Error('Listing not found.');

    if (action === 'remove') {
      const cleanReason = String(reason || '').trim();
      if (!cleanReason) throw new Error('Please provide a moderation reason to remove a listing.');
      listing.status = 'removed_by_admin';
      listing.remainingCount = 0;
      listing.moderationReason = cleanReason;
      listing.moderatedAt = nowIso();
      await this.driver.put('listings', listing);

      const requests = await this.driver.getAll('requests');
      for (const req of requests) {
        if (req.listingId === listingId && (req.status === 'pending' || req.status === 'approved')) {
          req.status = 'cancelled';
          req.donorResponseNote = `Cancelled by network coordinator: ${cleanReason}`;
          req.updatedAt = nowIso();
          await this.driver.put('requests', req);
        }
      }

      await this._writeAudit(actor, 'listing_removed', 'listing', listing.id, `${listing.title} — ${cleanReason}`);
      return listing;
    }

    if (action === 'restore') {
      if (listing.status !== 'removed_by_admin' && listing.status !== 'under_review') {
        throw new Error('Only removed or under-review listings can be restored.');
      }
      listing.status = 'available';
      listing.remainingCount = listing.remainingCount > 0 ? listing.remainingCount : listing.quantityCount;
      listing.moderationReason = '';
      await this.driver.put('listings', listing);
      await this._writeAudit(
        actor,
        'listing_restored',
        'listing',
        listing.id,
        `${listing.title} — ${reason || 'Restored by coordinator'}`
      );
      return listing;
    }

    throw new Error('Invalid listing moderation action.');
  }

  async adminInterveneRequest(adminId, requestId, { action, reason }) {
    const actor = await this._requireAdmin(adminId);
    const req = await this.driver.get('requests', requestId);
    if (!req) throw new Error('Request not found.');
    const listing = await this.driver.get('listings', req.listingId);

    if (action === 'cancel') {
      if (req.status !== 'pending' && req.status !== 'approved') {
        throw new Error('Only pending or approved requests can be cancelled.');
      }
      const wasApproved = req.status === 'approved';
      const cleanReason = String(reason || '').trim() || 'Closed by coordinator';
      req.status = 'cancelled';
      req.donorResponseNote = `Coordinator note: ${cleanReason}`;
      req.updatedAt = nowIso();
      await this.driver.put('requests', req);

      if (wasApproved && listing && listing.status !== 'cancelled' && listing.status !== 'removed_by_admin' && listing.status !== 'picked_up') {
        listing.remainingCount = Math.min(listing.quantityCount, listing.remainingCount + req.requestedCount);
        if (listing.remainingCount > 0) listing.status = 'available';
        await this.driver.put('listings', listing);
      }

      await this._writeAudit(actor, 'request_cancelled', 'request', req.id, cleanReason);
      return req;
    }

    if (action === 'complete') {
      if (req.status !== 'approved') {
        throw new Error('Only approved requests can be marked completed.');
      }
      req.status = 'completed';
      req.updatedAt = nowIso();
      await this.driver.put('requests', req);
      if (listing && listing.remainingCount <= 0) {
        const allReqs = await this.driver.getAll('requests');
        const hasOpenApproved = allReqs.some((r) => r.listingId === listing.id && r.status === 'approved');
        if (!hasOpenApproved) {
          listing.status = 'picked_up';
          await this.driver.put('listings', listing);
        }
      }
      await this._writeAudit(actor, 'request_completed_by_admin', 'request', req.id, reason || 'Confirmed completed by coordinator');
      return req;
    }

    throw new Error('Invalid request intervention action.');
  }

  async adminRevealPrivateDetails(adminId, targetType, targetId, reason) {
    const actor = await this._requireAdmin(adminId);
    const cleanReason = String(reason || '').trim() || 'Safety / pickup coordination review';

    if (targetType === 'listing') {
      const listing = await this.driver.get('listings', targetId);
      if (!listing) throw new Error('Listing not found.');
      const donor = await this.driver.get('users', listing.donorId);
      await this._writeAudit(
        actor,
        'revealed_listing_contact',
        'listing',
        listing.id,
        `${listing.title} — ${cleanReason}`
      );
      return {
        title: listing.title,
        exactAddress: listing.exactAddress,
        pickupInstructions: listing.pickupInstructions,
        donorName: donor?.name || 'Donor',
        donorPhone: donor?.phone || 'N/A',
        phoneVerified: Boolean(donor?.phoneVerified)
      };
    }

    if (targetType === 'user') {
      const user = await this.driver.get('users', targetId);
      if (!user) throw new Error('User not found.');
      await this._writeAudit(
        actor,
        'revealed_user_phone',
        'user',
        user.id,
        `${user.name} — ${cleanReason}`
      );
      return {
        name: user.name,
        phone: user.phone,
        phoneVerified: Boolean(user.phoneVerified)
      };
    }

    throw new Error('Invalid reveal target.');
  }

  async reportListing(reporterId, { listingId, reason, details }) {
    const reporter = await this.driver.get('users', reporterId);
    if (!reporter) throw new Error('Sign in to report a suspicious listing.');
    if (reporter.accountStatus === 'suspended') {
      throw new Error('Suspended accounts cannot submit reports.');
    }
    const listing = await this.driver.get('listings', listingId);
    if (!listing) throw new Error('Listing not found.');
    if (listing.donorId === reporterId) {
      throw new Error('You cannot report your own listing.');
    }
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) throw new Error('Select a reason for reporting this listing.');

    const allReports = await this.driver.getAll('reports');
    const alreadyOpen = allReports.find(
      (r) => r.listingId === listingId && r.reporterId === reporterId && r.status === 'open'
    );
    if (alreadyOpen) {
      throw new Error('You have already submitted an open report on this listing.');
    }

    const report = {
      id: uid('rpt'),
      listingId,
      donorId: listing.donorId,
      reporterId,
      reporterName: reporter.name,
      reason: cleanReason,
      details: String(details || '').trim(),
      status: 'open',
      createdAt: nowIso()
    };
    await this.driver.put('reports', report);

    const openForListing =
      allReports.filter((r) => r.listingId === listingId && r.status === 'open').length + 1;
    if (openForListing >= 2 && (listing.status === 'available' || listing.status === 'reserved')) {
      listing.status = 'under_review';
      listing.moderationReason = 'Auto-held for coordinator review after 2+ community reports.';
      await this.driver.put('listings', listing);
      await this._writeAudit(
        { id: 'system', name: 'Automated Safety Guard' },
        'auto_held_for_review',
        'listing',
        listing.id,
        `${listing.title} reached ${openForListing} open reports and was placed under review.`
      );
    }

    return { report, autoHeld: openForListing >= 2 };
  }

  async adminResolveReport(adminId, listingId, { decision, reason, suspendDonor }) {
    const actor = await this._requireAdmin(adminId);
    const listing = await this.driver.get('listings', listingId);
    if (!listing) throw new Error('Listing not found.');
    const cleanReason = String(reason || '').trim() || 'Reviewed by coordinator';

    const allReports = await this.driver.getAll('reports');
    const openReports = allReports.filter((r) => r.listingId === listingId && r.status === 'open');

    if (decision === 'dismiss') {
      for (const r of openReports) {
        r.status = 'dismissed';
        r.resolvedAt = nowIso();
        r.resolvedBy = actor.name;
        await this.driver.put('reports', r);
      }
      if (listing.status === 'under_review') {
        listing.status = listing.remainingCount > 0 ? 'available' : 'reserved';
        listing.moderationReason = '';
        await this.driver.put('listings', listing);
      }
      await this._writeAudit(
        actor,
        'reports_dismissed',
        'listing',
        listing.id,
        `${listing.title} — ${cleanReason}`
      );
      return listing;
    }

    if (decision === 'confirm_fake') {
      for (const r of openReports) {
        r.status = 'confirmed';
        r.resolvedAt = nowIso();
        r.resolvedBy = actor.name;
        await this.driver.put('reports', r);
      }
      await this.adminModerateListing(adminId, listingId, { action: 'remove', reason: cleanReason });
      if (suspendDonor) {
        await this.adminSetAccountStatus(adminId, listing.donorId, {
          status: 'suspended',
          reason: `Confirmed fake/misleading listing: ${cleanReason}`
        });
      }
      return listing;
    }

    throw new Error('Invalid resolution decision.');
  }

  /**
   * Privacy-aware projection of listings & requests for the current viewer.
   * Exact pickup address, door instructions, and phone numbers stay hidden
   * unless the viewer owns the listing or has an approved/completed request.
   */
  async getSnapshot(viewerId) {
    const [users, listings, requests, messages, auditLogs, reports] = await Promise.all([
      this.driver.getAll('users'),
      this.driver.getAll('listings'),
      this.driver.getAll('requests'),
      this.driver.getAll('messages'),
      this.driver.getAll('audit_logs'),
      this.driver.getAll('reports')
    ]);

    const userMap = new Map(users.map((u) => [u.id, u]));
    const viewer = viewerId ? userMap.get(viewerId) : null;
    const isAdmin = viewer?.role === 'admin';
    const listingMap = new Map(listings.map((l) => [l.id, l]));

    const donorStatsMap = new Map();
    for (const u of users) {
      donorStatsMap.set(u.id, { completedPickups: 0, openReports: 0 });
    }
    for (const r of requests) {
      if (r.status === 'completed') {
        const l = listingMap.get(r.listingId);
        if (l && donorStatsMap.has(l.donorId)) {
          donorStatsMap.get(l.donorId).completedPickups += 1;
        }
      }
    }
    for (const rp of reports) {
      if (rp.status === 'open' && donorStatsMap.has(rp.donorId)) {
        donorStatsMap.get(rp.donorId).openReports += 1;
      }
    }

    const safeListings = listings
      .filter(
        (l) =>
          (l.status !== 'removed_by_admin' && l.status !== 'under_review') ||
          viewerId === l.donorId
      )
      .slice()
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .map((listing) => {
        const donor = userMap.get(listing.donorId);
        const dStats = donorStatsMap.get(listing.donorId) || { completedPickups: 0, openReports: 0 };
        const openReportCount = reports.filter(
          (r) => r.listingId === listing.id && r.status === 'open'
        ).length;
        const viewerApproved = requests.some(
          (r) =>
            r.listingId === listing.id &&
            r.recipientId === viewerId &&
            (r.status === 'approved' || r.status === 'completed')
        );
        const isOwner = viewerId === listing.donorId;
        const canSeePickupDetails = isOwner || viewerApproved;

        return {
          ...listing,
          openReportCount,
          donorSummary: donor
            ? {
                id: donor.id,
                name: donor.name,
                donorKind: donor.donorKind,
                phoneVerified: Boolean(donor.phoneVerified),
                completedPickups: dStats.completedPickups,
                orgNote: donor.orgNote,
                neighborhood: donor.neighborhood,
                phone: canSeePickupDetails ? donor.phone : null
              }
            : null,
          exactAddress: canSeePickupDetails ? listing.exactAddress : null,
          pickupInstructions: canSeePickupDetails ? listing.pickupInstructions : null,
          contactUnlocked: canSeePickupDetails
        };
      });

    const safeRequests = requests
      .slice()
      .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
      .map((req) => {
        const listing = listingMap.get(req.listingId);
        const donor = listing ? userMap.get(listing.donorId) : null;
        const recipient = userMap.get(req.recipientId);
        const isDonor = listing && listing.donorId === viewerId;
        const isRecipient = req.recipientId === viewerId;
        const unlocked =
          (isDonor || isRecipient) && (req.status === 'approved' || req.status === 'completed');

        return {
          ...req,
          handoverPin: isDonor ? req.handoverPin : null,
          requiresHandoverPin: Boolean(req.handoverPin),
          listingTitle: listing ? listing.title : 'Removed listing',
          listingArea: listing ? listing.area : '',
          listingUnit: listing ? listing.quantityUnit : 'units',
          listingPickupWindow: listing ? listing.pickupWindow : null,
          listingStatus: listing ? listing.status : 'cancelled',
          exactAddress: unlocked && listing ? listing.exactAddress : null,
          pickupInstructions: unlocked && listing ? listing.pickupInstructions : null,
          donor: donor
            ? {
                id: donor.id,
                name: donor.name,
                donorKind: donor.donorKind,
                phoneVerified: Boolean(donor.phoneVerified),
                phone: unlocked || isDonor ? donor.phone : null
              }
            : null,
          recipient: recipient
            ? {
                id: recipient.id,
                name: recipient.name,
                donorKind: recipient.donorKind,
                phoneVerified: Boolean(recipient.phoneVerified),
                orgNote: recipient.orgNote,
                neighborhood: recipient.neighborhood,
                phone: unlocked || isRecipient ? recipient.phone : null
              }
            : null,
          messages:
            isDonor || isRecipient
              ? messages
                  .filter((m) => m.requestId === req.id)
                  .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
                  .map((m) => ({
                    ...m,
                    senderName: userMap.get(m.senderId)?.name || 'User'
                  }))
              : []
        };
      });

    const stats = {
      availableListings: listings.filter((l) => l.status === 'available' && l.remainingCount > 0)
        .length,
      confirmedDonors: users.filter((u) => u.role === 'donor' && u.phoneVerified).length,
      activeGroups: users.filter((u) => u.role === 'recipient').length,
      approvedOrCompletedPickups: requests.filter(
        (r) => r.status === 'approved' || r.status === 'completed'
      ).length
    };

    let adminView = null;
    if (isAdmin) {
      const nonAdminUsers = users.filter((u) => u.role !== 'admin');
      const confirmedCount = nonAdminUsers.filter((u) => u.phoneVerified).length;
      const openReports = reports.filter((r) => r.status === 'open');
      adminView = {
        metrics: {
          totalAccounts: users.length,
          donors: users.filter((u) => u.role === 'donor').length,
          recipients: users.filter((u) => u.role === 'recipient').length,
          suspendedAccounts: users.filter((u) => u.accountStatus === 'suspended').length,
          otpConfirmedRate:
            nonAdminUsers.length > 0 ? Math.round((confirmedCount / nonAdminUsers.length) * 100) : 0,
          totalListings: listings.length,
          activeListings: listings.filter((l) => l.status === 'available' && l.remainingCount > 0).length,
          removedListings: listings.filter((l) => l.status === 'removed_by_admin').length,
          openReports: openReports.length,
          underReviewListings: listings.filter((l) => l.status === 'under_review').length,
          pendingRequests: requests.filter((r) => r.status === 'pending').length,
          approvedPickups: requests.filter((r) => r.status === 'approved').length,
          completedPickups: requests.filter((r) => r.status === 'completed').length
        },
        users: users
          .slice()
          .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
          .map((u) => {
            const dStats = donorStatsMap.get(u.id) || { completedPickups: 0, openReports: 0 };
            return {
              id: u.id,
              name: u.name,
              role: u.role,
              donorKind: u.donorKind,
              maskedPhone: this._maskPhone(u.phone),
              phoneVerified: Boolean(u.phoneVerified),
              phoneVerifiedAt: u.phoneVerifiedAt,
              accountStatus: u.accountStatus || 'active',
              neighborhood: u.neighborhood,
              orgNote: u.orgNote,
              createdAt: u.createdAt,
              listingCount: listings.filter((l) => l.donorId === u.id).length,
              requestCount: requests.filter((r) => r.recipientId === u.id).length,
              completedPickups: dStats.completedPickups,
              openReports: dStats.openReports
            };
          }),
        listings: listings
          .slice()
          .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
          .map((l) => {
            const donor = userMap.get(l.donorId);
            const openCount = reports.filter((r) => r.listingId === l.id && r.status === 'open').length;
            return {
              ...l,
              exactAddress: null,
              pickupInstructions: null,
              donorName: donor?.name || 'Unknown',
              donorKind: donor?.donorKind || 'household',
              donorPhoneVerified: Boolean(donor?.phoneVerified),
              donorAccountStatus: donor?.accountStatus || 'active',
              openReportCount: openCount,
              requestCount: requests.filter((r) => r.listingId === l.id).length
            };
          }),
        requests: requests
          .slice()
          .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
          .map((r) => {
            const listing = listingMap.get(r.listingId);
            const donor = listing ? userMap.get(listing.donorId) : null;
            const recipient = userMap.get(r.recipientId);
            return {
              ...r,
              listingTitle: listing?.title || 'Removed listing',
              listingArea: listing?.area || '',
              listingUnit: listing?.quantityUnit || 'units',
              donorName: donor?.name || 'Unknown',
              donorPhoneVerified: Boolean(donor?.phoneVerified),
              recipientName: recipient?.name || 'Unknown',
              recipientPhoneVerified: Boolean(recipient?.phoneVerified)
            };
          }),
        reports: reports
          .slice()
          .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
          .map((rp) => {
            const listing = listingMap.get(rp.listingId);
            const donor = userMap.get(rp.donorId);
            return {
              ...rp,
              listingTitle: listing?.title || 'Removed listing',
              listingStatus: listing?.status || 'removed_by_admin',
              listingPhoto: listing?.photoDataUrl || null,
              donorName: donor?.name || 'Unknown'
            };
          }),
        auditLogs: auditLogs
          .slice()
          .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      };
    }

    return {
      listings: safeListings,
      requests: safeRequests,
      stats,
      adminView,
      meta: {
        hasAdmin: users.some((u) => u.role === 'admin')
      }
    };
  }
}

class RemoteApiDatabase {
  constructor(initialPayload = null) {
    this.isRemote = true;
    this.storageMode = 'Netlify DB (Postgres)';
    this._cachedUser = initialPayload ? initialPayload.user : null;
    this._cachedSnapshot = initialPayload ? initialPayload.snapshot : null;
  }

  async _api(path, options = {}) {
    const res = await fetch(path, {
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {})
      },
      ...options
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  async init() {
    return this;
  }

  async _refreshCache() {
    const data = await this._api('/api/snapshot', { method: 'GET' });
    this._cachedUser = data.user || null;
    this._cachedSnapshot = data.snapshot;
    return data;
  }

  async getCurrentUser() {
    if (this._cachedUser !== undefined && this._cachedSnapshot) {
      return this._cachedUser;
    }
    const data = await this._refreshCache();
    return data.user;
  }

  async getSnapshot() {
    const data = await this._refreshCache();
    return data.snapshot;
  }

  async registerUser(payload) {
    const data = await this._api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    this._cachedUser = data.user;
    return data.user;
  }

  async loginWithPhone(payload) {
    const data = await this._api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    this._cachedUser = data.user;
    return data.user;
  }

  async logout() {
    await this._api('/api/auth/logout', { method: 'POST', body: '{}' });
    this._cachedUser = null;
  }

  async updateProfile(_userId, payload) {
    const data = await this._api('/api/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify(payload)
    });
    this._cachedUser = data.user;
    return data.user;
  }

  async requestOtp(_userId, phone) {
    return this._api('/api/auth/otp/request', {
      method: 'POST',
      body: JSON.stringify({ phone })
    });
  }

  async verifyOtp(_userId, code) {
    const data = await this._api('/api/auth/otp/verify', {
      method: 'POST',
      body: JSON.stringify({ code })
    });
    this._cachedUser = data.user;
    return data.user;
  }

  async createListing(_donorId, payload) {
    return this._api('/api/listings', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  }

  async cancelListing(listingId) {
    return this._api(`/api/listings/${encodeURIComponent(listingId)}/cancel`, {
      method: 'POST',
      body: '{}'
    });
  }

  async reportListing(_reporterId, { listingId, reason, details }) {
    return this._api(`/api/listings/${encodeURIComponent(listingId)}/report`, {
      method: 'POST',
      body: JSON.stringify({ reason, details })
    });
  }

  async createRequest(_recipientId, payload) {
    return this._api('/api/requests', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  }

  async respondToRequest(requestId, _donorId, payload) {
    return this._api(`/api/requests/${encodeURIComponent(requestId)}/respond`, {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  }

  async markRequestCompleted(requestId, _actorId, handoverPin = '') {
    return this._api(`/api/requests/${encodeURIComponent(requestId)}/complete`, {
      method: 'POST',
      body: JSON.stringify({ handoverPin })
    });
  }

  async cancelRequestByRecipient(requestId) {
    return this._api(`/api/requests/${encodeURIComponent(requestId)}/cancel`, {
      method: 'POST',
      body: '{}'
    });
  }

  async addCoordinationMessage(requestId, _senderId, text) {
    return this._api(`/api/requests/${encodeURIComponent(requestId)}/messages`, {
      method: 'POST',
      body: JSON.stringify({ text })
    });
  }

  async adminSetAccountStatus(_adminId, targetUserId, payload) {
    return this._api(`/api/admin/users/${encodeURIComponent(targetUserId)}/status`, {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  }

  async adminModerateListing(_adminId, listingId, payload) {
    return this._api(`/api/admin/listings/${encodeURIComponent(listingId)}/moderate`, {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  }

  async adminInterveneRequest(_adminId, requestId, payload) {
    return this._api(`/api/admin/requests/${encodeURIComponent(requestId)}/intervene`, {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  }

  async adminResolveReport(_adminId, listingId, payload) {
    return this._api(`/api/admin/reports/${encodeURIComponent(listingId)}/resolve`, {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  }

  async adminRevealPrivateDetails(_adminId, targetType, targetId, reason) {
    return this._api('/api/admin/reveal', {
      method: 'POST',
      body: JSON.stringify({ targetType, targetId, reason })
    });
  }

  async setupInitialAdmin(payload) {
    const data = await this._api('/api/auth/setup-admin', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    this._cachedUser = data.user;
    return data.user;
  }
}

window.FoodNetworkDB = new FoodNetworkDatabase();
