/**
 * Zero Waste Food Network — Interactive UI Controller
 */

(function () {
  let db = window.FoodNetworkDB;

  const state = {
    currentView: 'browse',
    currentUser: null,
    snapshot: {
      listings: [],
      requests: [],
      stats: {
        availableListings: 0,
        confirmedDonors: 0,
        activeGroups: 0,
        approvedOrCompletedPickups: 0
      },
      meta: { hasAdmin: false }
    },
    activeCoordinationRequestId: null,
    adminTab: 'users',
    pendingPhotoDataUrl: null
  };

  const KIND_LABELS = {
    household: 'Household donor',
    community: 'Informal community donor',
    organization: 'Local organization',
    ngo: 'NGO',
    community_group: 'Community group',
    admin: 'Network Coordinator (Admin)'
  };

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatStatusLabel(status) {
    return String(status || '').replace(/_/g, ' ');
  }

  function formatTimeShort(iso) {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return iso;
    }
  }

  function renderPhoneTrustBadge(verified) {
    if (verified) {
      return '<span class="trust-badge trust-confirmed">Phone confirmed (OTP)</span>';
    }
    return '<span class="trust-badge trust-self">Phone unconfirmed</span>';
  }

  function renderTrackRecordBadge(completedPickups) {
    if (completedPickups > 0) {
      return `<span class="trust-badge trust-confirmed">${completedPickups} verified pickup${completedPickups === 1 ? '' : 's'}</span>`;
    }
    return '<span class="trust-badge trust-self">New donor (0 verified pickups)</span>';
  }

  const ICONS = {
    clock: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
    pin: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>',
    box: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>',
    lock: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
    unlock: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>'
  };

  function renderRequestStepper(status) {
    if (status === 'declined' || status === 'cancelled') {
      return '';
    }
    const step1 = 'is-done';
    const step2 = status === 'approved' || status === 'completed' ? 'is-done' : 'is-active';
    const step3 = status === 'completed' ? 'is-done' : status === 'approved' ? 'is-active' : '';
    return `
      <div class="pickup-stepper" aria-label="Pickup progress">
        <div class="step-pill ${step1}">1. Requested</div>
        <div class="step-pill ${step2}">2. Approved &amp; Unlocked</div>
        <div class="step-pill ${step3}">3. PIN Verified</div>
      </div>
    `;
  }

  function compressImageToDataUrl(file) {
    return new Promise((resolve, reject) => {
      if (!file || !file.type.startsWith('image/')) {
        reject(new Error('Please select a valid image file.'));
        return;
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Failed to read image file.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Invalid image format.'));
        img.onload = () => {
          const maxW = 640;
          const scale = img.width > maxW ? maxW / img.width : 1;
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/jpeg', 0.78));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function showToast(message, isError = false) {
    const container = document.getElementById('toast-container');
    const el = document.createElement('div');
    el.className = `toast${isError ? ' toast-error' : ''}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 4200);
  }

  function setAuthMode(mode, prefillRole = null) {
    document.querySelectorAll('.auth-tab').forEach((t) => {
      t.classList.toggle('is-active', t.dataset.authMode === mode);
    });
    document.getElementById('register-form').hidden = mode !== 'register';
    document.getElementById('login-form').hidden = mode !== 'login';
    if (prefillRole && mode === 'register') {
      const roleSelect = document.getElementById('reg-role');
      roleSelect.value = prefillRole;
      updateRegisterKindOptions();
    }
  }

  function switchView(viewName) {
    const user = state.currentUser;
    if (viewName === 'post') {
      if (!user) {
        showToast('Sign in or register as a donor to post surplus food.');
        setAuthMode('register', 'donor');
        viewName = 'account';
      } else if (user.role !== 'donor') {
        showToast('Only donor accounts can post surplus food.', true);
        viewName = user.role === 'admin' ? 'admin' : 'browse';
      }
    } else if (viewName === 'requests') {
      if (!user) {
        showToast('Sign in to view your requests and pickups.');
        setAuthMode('login');
        viewName = 'account';
      } else if (user.role === 'admin') {
        viewName = 'admin';
      }
    } else if (viewName === 'admin') {
      if (!user || user.role !== 'admin') {
        showToast('Admin privileges required.', true);
        viewName = user ? 'browse' : 'account';
      }
    }

    state.currentView = viewName;
    document.querySelectorAll('.view-section').forEach((sec) => {
      sec.hidden = sec.id !== `view-${viewName}`;
    });
    document.querySelectorAll('.main-nav .nav-btn, .mobile-bottom-nav .mob-nav-btn').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.view === viewName);
    });
    if (viewName === 'post') {
      renderPostGate();
    }
    if (viewName === 'requests') {
      renderRequestsView();
    }
    if (viewName === 'account') {
      renderAccountView();
    }
    if (viewName === 'admin') {
      renderAdminView();
    }
    if (window.scrollY > 80) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  function openModal(id) {
    const modal = document.getElementById(id);
    if (modal) modal.hidden = false;
  }

  function closeModal(id) {
    const modal = document.getElementById(id);
    if (modal) modal.hidden = true;
  }

  async function refreshState() {
    state.currentUser = await db.getCurrentUser();
    state.snapshot = await db.getSnapshot(state.currentUser ? state.currentUser.id : null);
    renderHeader();
    renderStats();
    renderListings();
    renderPostGate();
    renderRequestsView();
    renderAccountView();
    renderAdminView();

    if (state.activeCoordinationRequestId && !document.getElementById('modal-coordination').hidden) {
      renderCoordinationModal(state.activeCoordinationRequestId);
    }
  }

  function renderHeader() {
    const authBtn = document.getElementById('btn-open-auth');
    const userPill = document.getElementById('active-user-pill');
    const pillName = document.getElementById('pill-user-name');
    const pillBadge = document.getElementById('pill-user-badge');

    const navPost = document.getElementById('nav-btn-post');
    const navReq = document.getElementById('nav-btn-requests');
    const navAcc = document.getElementById('nav-btn-account');
    const navAdmin = document.getElementById('nav-btn-admin');
    const navLabelReq = document.getElementById('nav-label-requests');
    const navLabelAcc = document.getElementById('nav-label-account');

    const mobPost = document.getElementById('mob-btn-post');
    const mobReq = document.getElementById('mob-btn-requests');
    const mobAdmin = document.getElementById('mob-btn-admin');
    const mobLabelReq = document.getElementById('mob-label-requests');
    const mobLabelAcc = document.getElementById('mob-label-account');

    const reqBadge = document.getElementById('nav-badge-requests');
    const mobReqBadge = document.getElementById('mob-badge-requests');
    const suspendedBanner = document.getElementById('suspended-banner');
    const heroActions = document.getElementById('hero-actions');

    const user = state.currentUser;
    if (user) {
      authBtn.hidden = true;
      userPill.hidden = false;
      pillName.textContent = user.name;
      suspendedBanner.hidden = user.accountStatus !== 'suspended';

      const isDonor = user.role === 'donor';
      const isRecipient = user.role === 'recipient';
      const isAdmin = user.role === 'admin';

      navPost.hidden = !isDonor;
      mobPost.hidden = !isDonor;

      navReq.hidden = !(isDonor || isRecipient);
      mobReq.hidden = !(isDonor || isRecipient);
      navLabelReq.textContent = isDonor ? 'Incoming Requests' : 'My Pickups';
      mobLabelReq.textContent = isDonor ? 'Requests' : 'Pickups';

      navAcc.hidden = false;
      navLabelAcc.textContent = isAdmin ? 'My Account' : 'Profile & OTP';
      mobLabelAcc.textContent = isAdmin ? 'Account' : 'Profile';

      navAdmin.hidden = !isAdmin;
      mobAdmin.hidden = !isAdmin;

      if (isAdmin) {
        pillBadge.className = 'trust-badge trust-confirmed';
        pillBadge.textContent = 'Admin';
        heroActions.innerHTML = `
          <button type="button" class="btn btn-hero-primary" data-jump="admin">Open Admin Console</button>
          <button type="button" class="btn btn-hero-ghost" data-jump="account">My Account</button>
        `;
      } else {
        if (user.phoneVerified) {
          pillBadge.className = 'trust-badge trust-confirmed';
          pillBadge.textContent = 'OTP Confirmed';
        } else {
          pillBadge.className = 'trust-badge trust-self';
          pillBadge.textContent = 'Unconfirmed';
        }
        heroActions.innerHTML = isDonor
          ? `<button type="button" class="btn btn-hero-primary" data-jump="post">+ Post Surplus Food</button>
             <button type="button" class="btn btn-hero-ghost" data-jump="requests">Incoming Requests</button>`
          : `<button type="button" class="btn btn-hero-primary" data-jump="requests">My Pickups</button>
             <button type="button" class="btn btn-hero-ghost" data-jump="account">Profile &amp; OTP</button>`;
      }
    } else {
      authBtn.hidden = false;
      userPill.hidden = true;
      suspendedBanner.hidden = true;

      navPost.hidden = true;
      navReq.hidden = true;
      navAcc.hidden = true;
      navAdmin.hidden = true;

      mobPost.hidden = true;
      mobReq.hidden = true;
      mobAdmin.hidden = true;
      mobLabelAcc.textContent = 'Sign in';

      heroActions.innerHTML = `
        <button type="button" class="btn btn-hero-primary" data-jump-auth="register-donor">Donate Surplus Food</button>
        <button type="button" class="btn btn-hero-ghost" data-jump-auth="login">Sign in as NGO / Admin</button>
      `;
    }

    // Count actionable items for Donor / NGO only
    let actionable = 0;
    if (user) {
      if (user.role === 'donor') {
        const myListingIds = new Set(
          state.snapshot.listings.filter((l) => l.donorId === user.id).map((l) => l.id)
        );
        actionable = state.snapshot.requests.filter(
          (r) => myListingIds.has(r.listingId) && (r.status === 'pending' || r.status === 'approved')
        ).length;
      } else if (user.role === 'recipient') {
        actionable = state.snapshot.requests.filter(
          (r) => r.recipientId === user.id && (r.status === 'pending' || r.status === 'approved')
        ).length;
      }
    }

    if (actionable > 0) {
      reqBadge.hidden = false;
      reqBadge.textContent = String(actionable);
      mobReqBadge.hidden = false;
      mobReqBadge.textContent = String(actionable);
    } else {
      reqBadge.hidden = true;
      mobReqBadge.hidden = true;
    }
  }

  function renderStats() {
    const { stats } = state.snapshot;
    const strip = document.getElementById('stats-strip');
    strip.innerHTML = `
      <div class="stat-card">
        <span class="stat-value">${stats.availableListings}</span>
        <span class="stat-label">Available food listings</span>
      </div>
      <div class="stat-card">
        <span class="stat-value">${stats.confirmedDonors}</span>
        <span class="stat-label">OTP-confirmed donors</span>
      </div>
      <div class="stat-card">
        <span class="stat-value">${stats.activeGroups}</span>
        <span class="stat-label">NGOs &amp; community groups</span>
      </div>
      <div class="stat-card">
        <span class="stat-value">${stats.approvedOrCompletedPickups}</span>
        <span class="stat-label">Approved / completed pickups</span>
      </div>
    `;
  }

  function getFilteredListings() {
    const query = document.getElementById('filter-search').value.trim().toLowerCase();
    const category = document.getElementById('filter-category').value;
    const storage = document.getElementById('filter-storage').value;
    const statusFilter = document.getElementById('filter-status').value;
    const verifiedOnly = document.getElementById('filter-verified-only').checked;

    return state.snapshot.listings.filter((item) => {
      if (statusFilter === 'available' && (item.status !== 'available' || item.remainingCount <= 0)) {
        return false;
      }
      if (category !== 'all' && item.category !== category) return false;
      if (storage !== 'all' && item.handling?.storage !== storage) return false;
      if (verifiedOnly && !item.donorSummary?.phoneVerified) return false;

      if (query) {
        const haystack = [
          item.title,
          item.description,
          item.area,
          item.category,
          item.donorSummary?.name,
          item.handling?.allergens
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });
  }

  function renderListings() {
    const grid = document.getElementById('listings-grid');
    const items = getFilteredListings();

    if (items.length === 0) {
      grid.innerHTML = `
        <div class="empty-state" style="grid-column: 1 / -1;">
          <p><strong>No matching food listings found.</strong></p>
          <p class="muted">Try adjusting your search filters or post new surplus food.</p>
        </div>
      `;
      return;
    }

    const viewer = state.currentUser;

    grid.innerHTML = items
      .map((item, idx) => {
        const donor = item.donorSummary;
        const isOwner = viewer && viewer.id === item.donorId;
        const existingReq = viewer
          ? state.snapshot.requests.find(
              (r) =>
                r.listingId === item.id &&
                r.recipientId === viewer.id &&
                (r.status === 'pending' || r.status === 'approved')
            )
          : null;

        const dietaryTags = (item.handling?.dietary || [])
          .map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`)
          .join('');

        let actionHtml = '';
        if (isOwner) {
          actionHtml = `<button type="button" class="btn btn-secondary btn-sm" data-manage-listing="${escapeHtml(item.id)}">Manage in Requests</button>`;
        } else if (existingReq) {
          actionHtml = `<button type="button" class="btn btn-secondary btn-sm" data-open-requests="1">Request ${escapeHtml(existingReq.status)}</button>`;
        } else if (item.status === 'available' && item.remainingCount > 0) {
          actionHtml = `<button type="button" class="btn btn-primary btn-sm" data-request-listing="${escapeHtml(item.id)}">Request Food</button>`;
        } else {
          actionHtml = `<span class="muted">Not accepting requests</span>`;
        }

        const reportBtnHtml =
          viewer && !isOwner && item.status !== 'cancelled' && item.status !== 'picked_up'
            ? `<button type="button" class="btn btn-ghost btn-sm" data-report-listing="${escapeHtml(item.id)}">Report</button>`
            : '';

        const photoHtml = item.photoDataUrl
          ? `<div class="listing-photo-wrap">
               <img src="${escapeHtml(item.photoDataUrl)}" alt="Food photo for ${escapeHtml(item.title)}">
               <div class="listing-photo-caption">
                 <span class="trust-badge trust-self">Self-reported photo</span>
                 <span>Attached ${escapeHtml(formatTimeShort(item.photoAttachedAt))}</span>
               </div>
             </div>`
          : '';

        const pctRemaining =
          item.quantityCount > 0
            ? Math.max(0, Math.min(100, Math.round((item.remainingCount / item.quantityCount) * 100)))
            : 0;

        const pickupLockHtml = item.contactUnlocked
          ? `<div class="pickup-unlocked-box">
               <strong class="icon-inline">${ICONS.unlock} Pickup details unlocked:</strong> ${escapeHtml(item.exactAddress || '')}
               ${item.pickupInstructions ? `<br><span class="muted">Note: ${escapeHtml(item.pickupInstructions)}</span>` : ''}
               ${donor?.phone ? `<br><span>Phone: ${escapeHtml(donor.phone)}</span>` : ''}
             </div>`
          : `<div class="privacy-lock-note icon-inline">
               ${ICONS.lock}
               <span>Exact pickup address &amp; phone stay hidden until the donor approves your group's request.</span>
             </div>`;

        return `
          <article class="card listing-card" data-category="${escapeHtml(item.category)}" style="--stagger:${Math.min(idx, 10)}">
            <div class="listing-head">
              <div>
                <span class="listing-category">${escapeHtml(item.category)}</span>
                <h3 class="listing-title">${escapeHtml(item.title)}</h3>
              </div>
              <span class="status-pill status-${escapeHtml(item.status)}">${escapeHtml(formatStatusLabel(item.status))}</span>
            </div>

            ${item.description ? `<p class="muted" style="margin:0;">${escapeHtml(item.description)}</p>` : ''}

            ${photoHtml}

            <div class="listing-meta-grid">
              <div class="meta-item">
                <strong>Available Quantity</strong>
                <span class="icon-inline">${ICONS.box} ${escapeHtml(item.remainingCount)} of ${escapeHtml(item.quantityCount)} ${escapeHtml(item.quantityUnit)}</span>
                <div class="qty-bar" aria-hidden="true"><div class="qty-bar-fill" style="width:${pctRemaining}%"></div></div>
              </div>
              <div class="meta-item">
                <strong>Pickup Window</strong>
                <span class="icon-inline">${ICONS.clock} ${escapeHtml(item.pickupWindow?.date || '')} · ${escapeHtml(item.pickupWindow?.startTime || '')}–${escapeHtml(item.pickupWindow?.endTime || '')}</span>
              </div>
              <div class="meta-item">
                <strong>General Area (Self-reported)</strong>
                <span class="icon-inline">${ICONS.pin} ${escapeHtml(item.area)}</span>
              </div>
              <div class="meta-item">
                <strong>Storage (Self-reported)</strong>
                <span>${escapeHtml(item.handling?.storage || 'Not specified')}</span>
              </div>
            </div>

            ${dietaryTags ? `<div class="tags-row">${dietaryTags}</div>` : ''}

            <div class="handling-box">
              <strong>Handling &amp; allergens <span class="trust-badge trust-self">Self-reported</span></strong><br>
              <span>Allergens: ${escapeHtml(item.handling?.allergens || 'None specified')}</span>
              ${item.handling?.bestBefore ? ` · Best before: ${escapeHtml(item.handling.bestBefore)}` : ''}
              ${item.handling?.safetyNote ? `<br><span>${escapeHtml(item.handling.safetyNote)}</span>` : ''}
            </div>

            ${pickupLockHtml}

            <div class="donor-strip">
              <div class="donor-id-block">
                <div>
                  <strong>${escapeHtml(donor?.name || 'Donor')}</strong>
                  <span class="muted"> · ${escapeHtml(KIND_LABELS[donor?.donorKind] || 'Donor')} (self-reported)</span>
                </div>
                <div class="tags-row" style="margin-top:0.2rem;">
                  ${renderPhoneTrustBadge(Boolean(donor?.phoneVerified))}
                  ${renderTrackRecordBadge(donor?.completedPickups || 0)}
                </div>
              </div>
              <div class="listing-actions">
                ${reportBtnHtml}
                ${actionHtml}
              </div>
            </div>
          </article>
        `;
      })
      .join('');
  }

  function renderPostGate() {
    const gate = document.getElementById('post-gate-banner');
    const submitBtn = document.getElementById('btn-submit-listing');
    const user = state.currentUser;

    if (!user) {
      gate.hidden = false;
      gate.innerHTML = `
        <div>
          <strong>Sign in or register as a donor to publish food</strong>
          <div class="muted">Households, community groups, and organizations are welcome—no business license required.</div>
        </div>
        <button type="button" class="btn btn-primary btn-sm" data-jump="account">Sign in / Register</button>
      `;
      submitBtn.disabled = true;
      return;
    }

    if (user.accountStatus === 'suspended') {
      gate.hidden = false;
      gate.innerHTML = `
        <div>
          <strong>Account suspended</strong>
          <div class="muted">Suspended accounts cannot publish food listings.</div>
        </div>
      `;
      submitBtn.disabled = true;
      return;
    }

    if (user.role !== 'donor') {
      gate.hidden = false;
      const roleDesc =
        user.role === 'admin'
          ? `Signed in as Network Coordinator / Admin (${escapeHtml(user.name)})`
          : `Signed in as an NGO / Community Group (${escapeHtml(user.name)})`;
      gate.innerHTML = `
        <div>
          <strong>${roleDesc}</strong>
          <div class="muted">To post surplus food, switch to or register a Food Donor account.</div>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" data-jump="account">Switch Account</button>
      `;
      submitBtn.disabled = true;
      return;
    }

    if (!user.phoneVerified) {
      gate.hidden = false;
      gate.innerHTML = `
        <div>
          <strong>Confirm your phone number with a one-time code first</strong>
          <div class="muted">We require OTP phone confirmation for donors so NGOs can coordinate pickup reliably.</div>
        </div>
        <button type="button" class="btn btn-primary btn-sm" data-jump="account">Confirm Phone (OTP)</button>
      `;
      submitBtn.disabled = true;
      return;
    }

    gate.hidden = true;
    submitBtn.disabled = false;

    const areaInput = document.getElementById('post-area');
    if (areaInput && !areaInput.value && user.neighborhood) {
      areaInput.value = user.neighborhood;
    }
  }

  function renderRequestsView() {
    const container = document.getElementById('requests-container');
    const subtitle = document.getElementById('requests-subtitle');
    const user = state.currentUser;

    if (!user) {
      subtitle.textContent = 'Sign in to view your food requests, approvals, and pickup coordination details.';
      container.innerHTML = `
        <div class="empty-state">
          <p><strong>You are not signed in.</strong></p>
          <p class="muted">Sign in or pick a demo account to manage requests and pickups.</p>
          <button type="button" class="btn btn-primary" data-jump="account">Go to Account &amp; OTP</button>
        </div>
      `;
      return;
    }

    if (user.role === 'admin') {
      subtitle.textContent = 'Use the Admin Console for network-wide request and pickup oversight.';
      container.innerHTML = `
        <div class="empty-state">
          <p><strong>Signed in as Network Coordinator (Admin).</strong></p>
          <p class="muted">Manage all users, listings, requests, and audit logs from the Admin Console.</p>
          <button type="button" class="btn btn-primary" data-jump="admin">Open Admin Console</button>
        </div>
      `;
      return;
    }

    if (user.role === 'donor') {
      subtitle.textContent = `Manage incoming requests for your posted food (${user.name}).`;
      const myListings = state.snapshot.listings.filter((l) => l.donorId === user.id);
      const myListingIds = new Set(myListings.map((l) => l.id));
      const incoming = state.snapshot.requests.filter((r) => myListingIds.has(r.listingId));

      const incomingHtml =
        incoming.length === 0
          ? `<div class="empty-state"><p>No requests from NGOs or community groups yet.</p></div>`
          : incoming
              .map((req) => {
                const isPending = req.status === 'pending';
                const isApproved = req.status === 'approved';
                return `
                  <article class="card request-card">
                    <div class="request-head">
                      <div>
                        <span class="listing-category">${escapeHtml(req.listingTitle)}</span>
                        <h3>${escapeHtml(req.recipient?.name || 'Group')} · ${escapeHtml(req.requestedCount)} ${escapeHtml(req.listingUnit)}</h3>
                        <div class="tags-row" style="margin-top:0.25rem;">
                          <span class="trust-badge trust-self">${escapeHtml(KIND_LABELS[req.recipient?.donorKind] || 'Group')} (self-reported)</span>
                          ${renderPhoneTrustBadge(Boolean(req.recipient?.phoneVerified))}
                        </div>
                      </div>
                      <span class="status-pill status-${escapeHtml(req.status)}">${escapeHtml(req.status)}</span>
                    </div>

                    ${renderRequestStepper(req.status)}

                    <p class="muted" style="margin:0;">
                      <strong>Proposed arrival:</strong> ${escapeHtml(req.proposedArrival || 'Within window')} ·
                      <strong>Note:</strong> ${escapeHtml(req.pickupNote || 'None')}
                    </p>
                    ${req.recipient?.orgNote ? `<p class="muted" style="margin:0;"><strong>Group info (self-reported):</strong> ${escapeHtml(req.recipient.orgNote)}</p>` : ''}
                    ${req.donorResponseNote ? `<p class="muted" style="margin:0;"><strong>Your response:</strong> ${escapeHtml(req.donorResponseNote)}</p>` : ''}

                    ${
                      isApproved
                        ? `<div class="pickup-unlocked-box">
                             <strong>Pickup approved — details shared:</strong>
                             Recipient phone: ${escapeHtml(req.recipient?.phone || 'Not provided')} ·
                             Address shared: ${escapeHtml(req.exactAddress || '')}
                             ${
                               req.handoverPin
                                 ? `<div style="margin-top:0.45rem;display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;">
                                      <span class="pin-pill">Handover PIN: ${escapeHtml(req.handoverPin)}</span>
                                      <button type="button" class="btn btn-secondary btn-sm" data-copy-pin="${escapeHtml(req.handoverPin)}">Copy PIN</button>
                                      <span class="muted">Share this 4-digit PIN with the recipient in person at pickup to verify handover.</span>
                                    </div>`
                                 : ''
                             }
                           </div>`
                        : ''
                    }

                    <div class="card-actions">
                      ${
                        isPending
                          ? `<button type="button" class="btn btn-primary btn-sm" data-respond-req="${escapeHtml(req.id)}" data-respond-action="approve">Approve Request</button>
                             <button type="button" class="btn btn-danger-outline btn-sm" data-respond-req="${escapeHtml(req.id)}" data-respond-action="decline">Decline</button>`
                          : ''
                      }
                      ${
                        isApproved || req.status === 'completed'
                          ? `<button type="button" class="btn btn-secondary btn-sm" data-open-coord="${escapeHtml(req.id)}">Coordination &amp; Notes (${req.messages.length})</button>`
                          : ''
                      }
                      ${
                        isApproved
                          ? `<button type="button" class="btn btn-primary btn-sm" data-complete-req="${escapeHtml(req.id)}">Mark Picked Up</button>`
                          : ''
                      }
                    </div>
                  </article>
                `;
              })
              .join('');

      const myListingsHtml =
        myListings.length === 0
          ? `<div class="empty-state"><p>You haven't posted any surplus food yet.</p></div>`
          : myListings
              .map((l) => `
                <article class="card request-card">
                  <div class="request-head">
                    <div>
                      <span class="listing-category">${escapeHtml(l.category)}</span>
                      <h3>${escapeHtml(l.title)}</h3>
                      <p class="muted" style="margin:0;">
                        ${escapeHtml(l.remainingCount)} of ${escapeHtml(l.quantityCount)} ${escapeHtml(l.quantityUnit)} remaining ·
                        Pickup ${escapeHtml(l.pickupWindow?.date || '')} ${escapeHtml(l.pickupWindow?.startTime || '')}–${escapeHtml(l.pickupWindow?.endTime || '')}
                      </p>
                    </div>
                    <span class="status-pill status-${escapeHtml(l.status)}">${escapeHtml(formatStatusLabel(l.status))}</span>
                  </div>
                  <div class="card-actions">
                    ${
                      l.status === 'available' || l.status === 'reserved'
                        ? `<button type="button" class="btn btn-danger-outline btn-sm" data-cancel-listing="${escapeHtml(l.id)}">Close Listing</button>`
                        : ''
                    }
                  </div>
                </article>
              `)
              .join('');

      container.innerHTML = `
        <div class="requests-stack">
          <div>
            <h2>Incoming Requests from NGOs &amp; Community Groups</h2>
            <div class="requests-stack">${incomingHtml}</div>
          </div>
          <div>
            <h2>Your Posted Food Listings</h2>
            <div class="requests-stack">${myListingsHtml}</div>
          </div>
        </div>
      `;
      return;
    }

    // Recipient (NGO / Community Group) view
    subtitle.textContent = `Track your food requests and unlocked pickup details (${user.name}).`;
    const myRequests = state.snapshot.requests.filter((r) => r.recipientId === user.id);

    if (myRequests.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <p><strong>No food requests yet.</strong></p>
          <p class="muted">Browse available food listings and submit a pickup request.</p>
          <button type="button" class="btn btn-primary" data-jump="browse">Browse Available Food</button>
        </div>
      `;
      return;
    }

    container.innerHTML = `
      <div class="requests-stack">
        ${myRequests
          .map((req) => {
            const unlocked = req.status === 'approved' || req.status === 'completed';
            return `
              <article class="card request-card">
                <div class="request-head">
                  <div>
                    <span class="listing-category">${escapeHtml(req.listingArea)}</span>
                    <h3>${escapeHtml(req.listingTitle)}</h3>
                    <p class="muted" style="margin:0;">
                      Requested: <strong>${escapeHtml(req.requestedCount)} ${escapeHtml(req.listingUnit)}</strong> ·
                      Arrival: ${escapeHtml(req.proposedArrival || 'Within window')} ·
                      Donor: <strong>${escapeHtml(req.donor?.name || 'Donor')}</strong>
                      ${renderPhoneTrustBadge(Boolean(req.donor?.phoneVerified))}
                    </p>
                  </div>
                  <span class="status-pill status-${escapeHtml(req.status)}">${escapeHtml(req.status)}</span>
                </div>

                ${renderRequestStepper(req.status)}

                ${req.pickupNote ? `<p class="muted" style="margin:0;"><strong>Your note:</strong> ${escapeHtml(req.pickupNote)}</p>` : ''}
                ${req.donorResponseNote ? `<p class="muted" style="margin:0;"><strong>Donor response:</strong> ${escapeHtml(req.donorResponseNote)}</p>` : ''}

                ${
                  unlocked
                    ? `<div class="pickup-unlocked-box">
                         <strong>Pickup Details Unlocked:</strong><br>
                         Address: ${escapeHtml(req.exactAddress || 'N/A')}<br>
                         ${req.pickupInstructions ? `Instructions: ${escapeHtml(req.pickupInstructions)}<br>` : ''}
                         Donor phone: ${escapeHtml(req.donor?.phone || 'N/A')}
                       </div>`
                    : `<div class="privacy-lock-note">Exact address &amp; donor phone stay hidden unless this request is approved.</div>`
                }

                <div class="card-actions">
                  ${
                    unlocked
                      ? `<button type="button" class="btn btn-secondary btn-sm" data-open-coord="${escapeHtml(req.id)}">Coordination &amp; Notes (${req.messages.length})</button>`
                      : ''
                  }
                  ${
                    req.status === 'approved'
                      ? `<button type="button" class="btn btn-primary btn-sm" data-complete-req="${escapeHtml(req.id)}">Mark Picked Up</button>`
                      : ''
                  }
                  ${
                    req.status === 'pending' || req.status === 'approved'
                      ? `<button type="button" class="btn btn-danger-outline btn-sm" data-cancel-req="${escapeHtml(req.id)}">Cancel Request</button>`
                      : ''
                  }
                </div>
              </article>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function renderAccountView() {
    const profileCard = document.getElementById('account-profile-card');
    const authCard = document.getElementById('account-auth-card');
    const pageTitle = document.getElementById('account-page-title');
    const pageSub = document.getElementById('account-page-subtitle');
    const otpSection = document.getElementById('profile-otp-section');
    const firstAdminBox = document.getElementById('first-admin-setup-box');
    const user = state.currentUser;
    const hasAdmin = Boolean(state.snapshot.meta?.hasAdmin);

    if (firstAdminBox) {
      firstAdminBox.hidden = Boolean(user || hasAdmin);
    }

    if (user) {
      profileCard.hidden = false;
      authCard.hidden = true;
      otpSection.hidden = user.role === 'admin';
      pageTitle.textContent = user.role === 'admin' ? 'Coordinator Account' : 'Your Profile & Phone Confirmation';
      pageSub.textContent =
        user.role === 'admin'
          ? 'Manage your coordinator profile or sign out.'
          : 'Confirm your phone number with a one-time code and manage how your details appear.';

      document.getElementById('prof-name').value = user.name || '';
      document.getElementById('prof-neighborhood').value = user.neighborhood || '';
      document.getElementById('prof-note').value = user.orgNote || '';
      document.getElementById('otp-phone-input').value = user.phone || '';

      const kindSelect = document.getElementById('prof-kind');
      const kindOptions =
        user.role === 'admin'
          ? [['admin', 'Network Coordinator (Admin)']]
          : user.role === 'donor'
            ? [
                ['household', 'Household / Individual (no license required)'],
                ['community', 'Informal Community Donor'],
                ['organization', 'Local Organization / Kitchen']
              ]
            : [
                ['ngo', 'NGO / Registered Nonprofit'],
                ['community_group', 'Community Group / Mutual Aid']
              ];
      kindSelect.innerHTML = kindOptions
        .map(([val, label]) => `<option value="${val}">${label}</option>`)
        .join('');
      kindSelect.value = user.donorKind;

      const otpBadge = document.getElementById('otp-status-badge');
      if (user.phoneVerified) {
        otpBadge.className = 'trust-badge trust-confirmed';
        otpBadge.textContent = 'Phone confirmed (OTP)';
      } else {
        otpBadge.className = 'trust-badge trust-self';
        otpBadge.textContent = 'Phone unconfirmed';
      }
    } else {
      profileCard.hidden = true;
      authCard.hidden = false;
      pageTitle.textContent = 'Sign In or Register';
      pageSub.textContent = 'Join as a food donor or NGO/community group, or sign in to access your workspace.';
    }
  }

  function renderAdminView() {
    const gate = document.getElementById('admin-gate-notice');
    const content = document.getElementById('admin-console-content');
    const user = state.currentUser;
    const adminData = state.snapshot.adminView;

    if (!user || user.role !== 'admin' || !adminData) {
      gate.hidden = false;
      content.hidden = true;
      return;
    }

    gate.hidden = true;
    content.hidden = false;

    const m = adminData.metrics;
    document.getElementById('admin-metrics-strip').innerHTML = `
      <div class="stat-card">
        <span class="stat-value">${m.totalAccounts}</span>
        <span class="stat-label">${m.donors} donors · ${m.recipients} groups · ${m.suspendedAccounts} suspended</span>
      </div>
      <div class="stat-card">
        <span class="stat-value">${m.otpConfirmedRate}%</span>
        <span class="stat-label">Members OTP-confirmed</span>
      </div>
      <div class="stat-card">
        <span class="stat-value">${m.activeListings} / ${m.totalListings}</span>
        <span class="stat-label">Active listings (${m.removedListings} admin-removed)</span>
      </div>
      <div class="stat-card">
        <span class="stat-value">${m.pendingRequests} / ${m.approvedPickups} / ${m.completedPickups}</span>
        <span class="stat-label">Pending / Approved / Completed</span>
      </div>
    `;

    document.querySelectorAll('.admin-tab').forEach((tab) => {
      tab.classList.toggle('is-active', tab.dataset.adminTab === state.adminTab);
    });

    const reportsBadge = document.getElementById('admin-reports-count');
    if (m.openReports > 0) {
      reportsBadge.hidden = false;
      reportsBadge.textContent = String(m.openReports);
    } else {
      reportsBadge.hidden = true;
    }

    const query = document.getElementById('admin-search').value.trim().toLowerCase();
    const body = document.getElementById('admin-panel-body');

    if (state.adminTab === 'users') {
      const rows = adminData.users.filter((u) => {
        if (!query) return true;
        return [u.name, u.role, u.donorKind, u.neighborhood, u.accountStatus, u.id]
          .join(' ')
          .toLowerCase()
          .includes(query);
      });

      if (rows.length === 0) {
        body.innerHTML = `<div class="empty-state"><p>No user accounts match that filter.</p></div>`;
        return;
      }

      body.innerHTML = rows
        .map((u) => {
          const isSelf = u.id === user.id;
          const isSuspended = u.accountStatus === 'suspended';
          return `
            <article class="card admin-row-card">
              <div class="admin-row-top">
                <div>
                  <strong>${escapeHtml(u.name)}</strong>
                  <span class="muted"> · ${escapeHtml(KIND_LABELS[u.donorKind] || u.role)}</span>
                  <div class="admin-meta-line" style="margin-top:0.25rem;">
                    <span>Area: ${escapeHtml(u.neighborhood || 'N/A')}</span>
                    <span>· Phone: <strong>${escapeHtml(u.maskedPhone)}</strong></span>
                    ${renderPhoneTrustBadge(u.phoneVerified)}
                    <span class="trust-badge trust-self">Self-reported profile</span>
                  </div>
                </div>
                <span class="status-pill status-${escapeHtml(u.accountStatus)}">${escapeHtml(u.accountStatus)}</span>
              </div>
              ${u.orgNote ? `<p class="muted" style="margin:0;">${escapeHtml(u.orgNote)}</p>` : ''}
              <div class="admin-meta-line">
                <span>Listings posted: <strong>${u.listingCount}</strong></span>
                <span>· Verified pickups: <strong>${u.completedPickups}</strong></span>
                <span>· Open flags: <strong>${u.openReports}</strong></span>
                <span>· Requests made: <strong>${u.requestCount}</strong></span>
                <span>· ID: <code>${escapeHtml(u.id)}</code></span>
              </div>
              <div class="card-actions">
                <button type="button" class="btn btn-secondary btn-sm" data-admin-reveal="user" data-target-id="${escapeHtml(u.id)}">Reveal Phone (Logged)</button>
                ${
                  !isSelf
                    ? isSuspended
                      ? `<button type="button" class="btn btn-primary btn-sm" data-admin-op="user:active" data-target-id="${escapeHtml(u.id)}" data-target-label="${escapeHtml(u.name)}">Reactivate Account</button>`
                      : `<button type="button" class="btn btn-danger-outline btn-sm" data-admin-op="user:suspended" data-target-id="${escapeHtml(u.id)}" data-target-label="${escapeHtml(u.name)}">Suspend Account</button>`
                    : '<span class="muted">Current admin session</span>'
                }
              </div>
            </article>
          `;
        })
        .join('');
      return;
    }

    if (state.adminTab === 'listings') {
      const rows = adminData.listings.filter((l) => {
        if (!query) return true;
        return [l.title, l.category, l.area, l.donorName, l.status, l.id]
          .join(' ')
          .toLowerCase()
          .includes(query);
      });

      if (rows.length === 0) {
        body.innerHTML = `<div class="empty-state"><p>No listings match that filter.</p></div>`;
        return;
      }

      body.innerHTML = rows
        .map((l) => {
          const isRemoved = l.status === 'removed_by_admin';
          return `
            <article class="card admin-row-card">
              <div class="admin-row-top">
                <div>
                  <span class="listing-category">${escapeHtml(l.category)}</span>
                  <h3 style="margin:0.1rem 0;">${escapeHtml(l.title)}</h3>
                  <div class="admin-meta-line">
                    <span>Donor: <strong>${escapeHtml(l.donorName)}</strong></span>
                    ${renderPhoneTrustBadge(l.donorPhoneVerified)}
                    <span>· Area: ${escapeHtml(l.area)}</span>
                  </div>
                </div>
                <span class="status-pill status-${escapeHtml(l.status)}">${escapeHtml(formatStatusLabel(l.status))}</span>
              </div>
              <div class="admin-meta-line">
                <span>Remaining: <strong>${escapeHtml(l.remainingCount)} / ${escapeHtml(l.quantityCount)} ${escapeHtml(l.quantityUnit)}</strong></span>
                <span>· Window: ${escapeHtml(l.pickupWindow?.date || '')} ${escapeHtml(l.pickupWindow?.startTime || '')}–${escapeHtml(l.pickupWindow?.endTime || '')}</span>
                <span>· Requests: <strong>${l.requestCount}</strong></span>
              </div>
              ${l.moderationReason ? `<p class="muted" style="margin:0;color:var(--danger-text);"><strong>Moderation note:</strong> ${escapeHtml(l.moderationReason)}</p>` : ''}
              <div class="card-actions">
                <button type="button" class="btn btn-secondary btn-sm" data-admin-reveal="listing" data-target-id="${escapeHtml(l.id)}">Reveal Pickup Details (Logged)</button>
                ${
                  isRemoved || l.status === 'under_review'
                    ? `<button type="button" class="btn btn-primary btn-sm" data-admin-op="listing:restore" data-target-id="${escapeHtml(l.id)}" data-target-label="${escapeHtml(l.title)}">Approve &amp; Restore</button>`
                    : l.status !== 'cancelled' && l.status !== 'picked_up'
                      ? `<button type="button" class="btn btn-danger-outline btn-sm" data-admin-op="listing:remove" data-target-id="${escapeHtml(l.id)}" data-target-label="${escapeHtml(l.title)}">Remove Listing</button>`
                      : ''
                }
              </div>
            </article>
          `;
        })
        .join('');
      return;
    }

    if (state.adminTab === 'requests') {
      const rows = adminData.requests.filter((r) => {
        if (!query) return true;
        return [r.listingTitle, r.donorName, r.recipientName, r.status, r.listingArea, r.id]
          .join(' ')
          .toLowerCase()
          .includes(query);
      });

      if (rows.length === 0) {
        body.innerHTML = `<div class="empty-state"><p>No requests match that filter.</p></div>`;
        return;
      }

      body.innerHTML = rows
        .map((r) => `
          <article class="card admin-row-card">
            <div class="admin-row-top">
              <div>
                <span class="listing-category">${escapeHtml(r.listingArea)}</span>
                <h3 style="margin:0.1rem 0;">${escapeHtml(r.listingTitle)} · ${escapeHtml(r.requestedCount)} ${escapeHtml(r.listingUnit)}</h3>
                <div class="admin-meta-line">
                  <span>Donor: <strong>${escapeHtml(r.donorName)}</strong></span>
                  ${renderPhoneTrustBadge(r.donorPhoneVerified)}
                  <span>→ Recipient: <strong>${escapeHtml(r.recipientName)}</strong></span>
                  ${renderPhoneTrustBadge(r.recipientPhoneVerified)}
                </div>
              </div>
              <span class="status-pill status-${escapeHtml(r.status)}">${escapeHtml(r.status)}</span>
            </div>
            ${r.pickupNote ? `<p class="muted" style="margin:0;"><strong>Pickup note:</strong> ${escapeHtml(r.pickupNote)}</p>` : ''}
            ${r.donorResponseNote ? `<p class="muted" style="margin:0;"><strong>Response / Coordinator note:</strong> ${escapeHtml(r.donorResponseNote)}</p>` : ''}
            <div class="card-actions">
              ${
                r.status === 'approved'
                  ? `<button type="button" class="btn btn-primary btn-sm" data-admin-op="request:complete" data-target-id="${escapeHtml(r.id)}" data-target-label="${escapeHtml(r.listingTitle)}">Mark Completed</button>`
                  : ''
              }
              ${
                r.status === 'pending' || r.status === 'approved'
                  ? `<button type="button" class="btn btn-danger-outline btn-sm" data-admin-op="request:cancel" data-target-id="${escapeHtml(r.id)}" data-target-label="${escapeHtml(r.listingTitle)}">Cancel Request</button>`
                  : ''
              }
            </div>
          </article>
        `)
        .join('');
      return;
    }

    if (state.adminTab === 'reports') {
      const rows = (adminData.reports || []).filter((rp) => {
        if (!query) return true;
        return [rp.listingTitle, rp.donorName, rp.reporterName, rp.reason, rp.details, rp.status]
          .join(' ')
          .toLowerCase()
          .includes(query);
      });

      if (rows.length === 0) {
        body.innerHTML = `<div class="empty-state"><p>No fake or suspicious listing reports found.</p></div>`;
        return;
      }

      body.innerHTML = rows
        .map((rp) => `
          <article class="card admin-row-card">
            <div class="admin-row-top">
              <div>
                <span class="listing-category">${escapeHtml(rp.reason)}</span>
                <h3 style="margin:0.1rem 0;">${escapeHtml(rp.listingTitle)}</h3>
                <div class="admin-meta-line">
                  <span>Donor: <strong>${escapeHtml(rp.donorName)}</strong></span>
                  <span>· Reported by: <strong>${escapeHtml(rp.reporterName)}</strong></span>
                  <span>· Listing status: <strong>${escapeHtml(formatStatusLabel(rp.listingStatus))}</strong></span>
                </div>
              </div>
              <span class="status-pill status-${escapeHtml(rp.status)}">${escapeHtml(rp.status)}</span>
            </div>
            ${rp.details ? `<p class="muted" style="margin:0;"><strong>Details:</strong> ${escapeHtml(rp.details)}</p>` : ''}
            ${
              rp.listingPhoto
                ? `<div class="photo-preview-wrap" style="margin-top:0;">
                     <img src="${escapeHtml(rp.listingPhoto)}" alt="Reported listing photo">
                     <span class="muted">Self-reported photo attached by donor</span>
                   </div>`
                : ''
            }
            <div class="card-actions">
              ${
                rp.status === 'open'
                  ? `<button type="button" class="btn btn-secondary btn-sm" data-resolve-report="dismiss" data-listing-id="${escapeHtml(rp.listingId)}" data-target-label="${escapeHtml(rp.listingTitle)}">Dismiss Flag &amp; Restore</button>
                     <button type="button" class="btn btn-danger-outline btn-sm" data-resolve-report="confirm_fake" data-listing-id="${escapeHtml(rp.listingId)}" data-target-label="${escapeHtml(rp.listingTitle)}">Confirm Fake → Remove &amp; Suspend</button>`
                  : `<span class="muted">Resolved by ${escapeHtml(rp.resolvedBy || 'Admin')}</span>`
              }
            </div>
          </article>
        `)
        .join('');
      return;
    }

    // Audit Log tab
    const logs = adminData.auditLogs.filter((entry) => {
      if (!query) return true;
      return [entry.action, entry.actorName, entry.targetType, entry.targetId, entry.reason]
        .join(' ')
        .toLowerCase()
        .includes(query);
    });

    if (logs.length === 0) {
      body.innerHTML = `<div class="empty-state"><p>No audit log entries match that filter.</p></div>`;
      return;
    }

    body.innerHTML = logs
      .map((entry) => `
        <article class="card admin-row-card">
          <div class="admin-row-top">
            <div class="admin-meta-line">
              <span class="audit-action-tag">${escapeHtml(entry.action)}</span>
              <strong>${escapeHtml(entry.actorName)}</strong>
              <span>· ${escapeHtml(entry.targetType)} <code>${escapeHtml(entry.targetId)}</code></span>
            </div>
            <span class="muted">${escapeHtml(new Date(entry.createdAt).toLocaleString())}</span>
          </div>
          <p class="muted" style="margin:0;">${escapeHtml(entry.reason)}</p>
        </article>
      `)
      .join('');
  }

  function renderCoordinationModal(requestId) {
    state.activeCoordinationRequestId = requestId;
    const req = state.snapshot.requests.find((r) => r.id === requestId);
    if (!req) {
      closeModal('modal-coordination');
      return;
    }

    const body = document.getElementById('modal-coord-body');
    const msgsHtml =
      req.messages.length === 0
        ? '<p class="muted" style="margin:0;">No coordination messages yet. Share arrival timing or gate updates below.</p>'
        : req.messages
            .map(
              (m) => `
                <div class="msg-bubble">
                  <div class="msg-meta">
                    <strong>${escapeHtml(m.senderName)}</strong>
                    <span>${escapeHtml(formatTimeShort(m.createdAt))}</span>
                  </div>
                  <div>${escapeHtml(m.text)}</div>
                </div>
              `
            )
            .join('');

    body.innerHTML = `
      <div class="modal-summary">
        <strong>${escapeHtml(req.listingTitle)}</strong> · ${escapeHtml(req.requestedCount)} ${escapeHtml(req.listingUnit)}
        <div class="muted">
          Status: <strong>${escapeHtml(req.status)}</strong> ·
          Window: ${escapeHtml(req.listingPickupWindow?.date || '')} ${escapeHtml(req.listingPickupWindow?.startTime || '')}–${escapeHtml(req.listingPickupWindow?.endTime || '')}
        </div>
      </div>

      <div class="pickup-unlocked-box">
        <strong>Exact Pickup Address:</strong> ${escapeHtml(req.exactAddress || 'Not available')}<br>
        ${req.pickupInstructions ? `<strong>Instructions:</strong> ${escapeHtml(req.pickupInstructions)}<br>` : ''}
        <strong>Donor:</strong> ${escapeHtml(req.donor?.name || '')} (${escapeHtml(req.donor?.phone || 'N/A')}) ${renderPhoneTrustBadge(Boolean(req.donor?.phoneVerified))}<br>
        <strong>Recipient:</strong> ${escapeHtml(req.recipient?.name || '')} (${escapeHtml(req.recipient?.phone || 'N/A')}) ${renderPhoneTrustBadge(Boolean(req.recipient?.phoneVerified))}
      </div>

      <div class="msg-thread">${msgsHtml}</div>

      <form id="coord-msg-form" class="otp-row" data-req-id="${escapeHtml(req.id)}">
        <input type="text" id="coord-msg-input" placeholder="Send a pickup update (e.g. Arriving in 10 mins)..." required>
        <button type="submit" class="btn btn-primary btn-sm">Send</button>
      </form>
    `;

    openModal('modal-coordination');
  }

  function updateRegisterKindOptions() {
    const role = document.getElementById('reg-role').value;
    const kindSelect = document.getElementById('reg-kind');
    const opts =
      role === 'donor'
        ? [
            ['household', 'Household / Individual (no license required)'],
            ['community', 'Informal Community Donor'],
            ['organization', 'Local Organization / Kitchen']
          ]
        : [
            ['ngo', 'NGO / Food Redistribution Org'],
            ['community_group', 'Community Group / Mutual Aid']
          ];
    kindSelect.innerHTML = opts.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  }

  function bindEvents() {
    // Navigation
    document.querySelectorAll('.main-nav .nav-btn, .mobile-bottom-nav .mob-nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });
    document.querySelector('.brand').addEventListener('click', (e) => {
      e.preventDefault();
      switchView('browse');
    });
    document.getElementById('btn-open-auth').addEventListener('click', () => switchView('account'));
    document.getElementById('active-user-pill').addEventListener('click', () => switchView('account'));
    document.getElementById('btn-dismiss-sms').addEventListener('click', () => {
      document.getElementById('sms-sim-banner').hidden = true;
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.querySelectorAll('.modal-backdrop').forEach((m) => {
          m.hidden = true;
        });
      }
    });
    window.addEventListener(
      'scroll',
      () => {
        document.body.classList.toggle('is-scrolled', window.scrollY > 12);
      },
      { passive: true }
    );

    // Global delegated clicks
    document.addEventListener('click', async (e) => {
      const jumpTarget = e.target.closest('[data-jump]');
      if (jumpTarget) {
        switchView(jumpTarget.dataset.jump);
        return;
      }

      const jumpAuth = e.target.closest('[data-jump-auth]');
      if (jumpAuth) {
        const mode = jumpAuth.dataset.jumpAuth;
        if (mode === 'register-donor') {
          setAuthMode('register', 'donor');
        } else {
          setAuthMode('login');
        }
        switchView('account');
        return;
      }

      const catPill = e.target.closest('[data-cat-pill]');
      if (catPill) {
        const val = catPill.dataset.catPill;
        document.getElementById('filter-category').value = val;
        document.querySelectorAll('[data-cat-pill]').forEach((p) => {
          p.classList.toggle('is-active', p.dataset.catPill === val);
        });
        renderListings();
        return;
      }

      const copyPinBtn = e.target.closest('[data-copy-pin]');
      if (copyPinBtn) {
        const pin = copyPinBtn.dataset.copyPin;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(pin).catch(() => {});
        }
        showToast(`Handover PIN ${pin} copied!`);
        return;
      }

      const closeBtn = e.target.closest('[data-close-modal]');
      if (closeBtn) {
        closeModal(closeBtn.dataset.closeModal);
        return;
      }

      if (e.target.classList && e.target.classList.contains('modal-backdrop')) {
        e.target.hidden = true;
        return;
      }

      const adminTabBtn = e.target.closest('[data-admin-tab]');
      if (adminTabBtn) {
        state.adminTab = adminTabBtn.dataset.adminTab;
        renderAdminView();
        return;
      }

      const revealBtn = e.target.closest('[data-admin-reveal]');
      if (revealBtn && state.currentUser?.role === 'admin') {
        try {
          const targetType = revealBtn.dataset.adminReveal;
          const targetId = revealBtn.dataset.targetId;
          const details = await db.adminRevealPrivateDetails(
            state.currentUser.id,
            targetType,
            targetId,
            'Coordinator inspection via Admin Console'
          );
          const revealBody = document.getElementById('modal-admin-reveal-body');
          if (targetType === 'listing') {
            revealBody.innerHTML = `
              <div class="pickup-unlocked-box">
                <strong>${escapeHtml(details.title)}</strong><br>
                Exact Address: ${escapeHtml(details.exactAddress)}<br>
                ${details.pickupInstructions ? `Instructions: ${escapeHtml(details.pickupInstructions)}<br>` : ''}
                Donor: ${escapeHtml(details.donorName)} (${escapeHtml(details.donorPhone)}) ${renderPhoneTrustBadge(details.phoneVerified)}
              </div>
              <p class="muted" style="margin-top:0.65rem;">This access has been recorded in the Admin Audit Log.</p>
            `;
          } else {
            revealBody.innerHTML = `
              <div class="pickup-unlocked-box">
                <strong>${escapeHtml(details.name)}</strong><br>
                Phone: ${escapeHtml(details.phone)} ${renderPhoneTrustBadge(details.phoneVerified)}
              </div>
              <p class="muted" style="margin-top:0.65rem;">This access has been recorded in the Admin Audit Log.</p>
            `;
          }
          await refreshState();
          openModal('modal-admin-reveal');
        } catch (err) {
          showToast(err.message, true);
        }
        return;
      }

      const adminOpBtn = e.target.closest('[data-admin-op]');
      if (adminOpBtn && state.currentUser?.role === 'admin') {
        const [kind, op] = adminOpBtn.dataset.adminOp.split(':');
        const targetId = adminOpBtn.dataset.targetId;
        const targetLabel = adminOpBtn.dataset.targetLabel || targetId;

        document.getElementById('admin-act-kind').value = kind;
        document.getElementById('admin-act-target-id').value = targetId;
        document.getElementById('admin-act-op').value = op;
        document.getElementById('admin-act-reason').value = '';

        const titles = {
          'user:suspended': 'Suspend Account',
          'user:active': 'Reactivate Account',
          'listing:remove': 'Remove Food Listing',
          'listing:restore': 'Restore Food Listing',
          'request:cancel': 'Cancel Request (Coordinator)',
          'request:complete': 'Mark Pickup Completed'
        };
        document.getElementById('modal-admin-action-title').textContent =
          titles[`${kind}:${op}`] || 'Admin Action';
        document.getElementById('modal-admin-action-summary').innerHTML =
          `Target: <strong>${escapeHtml(targetLabel)}</strong>`;
        openModal('modal-admin-action');
        return;
      }

      const resolveReportBtn = e.target.closest('[data-resolve-report]');
      if (resolveReportBtn && state.currentUser?.role === 'admin') {
        const decision = resolveReportBtn.dataset.resolveReport;
        const listingId = resolveReportBtn.dataset.listingId;
        const targetLabel = resolveReportBtn.dataset.targetLabel || listingId;
        document.getElementById('admin-act-kind').value = 'report';
        document.getElementById('admin-act-target-id').value = listingId;
        document.getElementById('admin-act-op').value = decision;
        document.getElementById('admin-act-reason').value = '';
        document.getElementById('modal-admin-action-title').textContent =
          decision === 'confirm_fake'
            ? 'Confirm Fake Listing → Remove & Suspend Donor'
            : 'Dismiss Report & Restore Listing';
        document.getElementById('modal-admin-action-summary').innerHTML =
          `Target: <strong>${escapeHtml(targetLabel)}</strong>`;
        openModal('modal-admin-action');
        return;
      }

      const reportBtn = e.target.closest('[data-report-listing]');
      if (reportBtn) {
        const listingId = reportBtn.dataset.reportListing;
        const listing = state.snapshot.listings.find((l) => l.id === listingId);
        if (!listing) return;
        document.getElementById('report-listing-id').value = listing.id;
        document.getElementById('report-reason').value = '';
        document.getElementById('report-details').value = '';
        document.getElementById('modal-report-summary').innerHTML = `
          <strong>${escapeHtml(listing.title)}</strong><br>
          <span class="muted">Donor: ${escapeHtml(listing.donorSummary?.name || 'Donor')} · Area: ${escapeHtml(listing.area)}</span>
        `;
        openModal('modal-report');
        return;
      }

      const reqListingBtn = e.target.closest('[data-request-listing]');
      if (reqListingBtn) {
        const listingId = reqListingBtn.dataset.requestListing;
        const user = state.currentUser;
        if (!user) {
          showToast('Please sign in as an NGO or community group to request food.', true);
          switchView('account');
          return;
        }
        if (user.role !== 'recipient') {
          showToast('Switch to an NGO or community group account to request food.', true);
          return;
        }
        const listing = state.snapshot.listings.find((l) => l.id === listingId);
        if (!listing) return;

        document.getElementById('req-listing-id').value = listing.id;
        const qtyInput = document.getElementById('req-qty');
        qtyInput.max = listing.remainingCount;
        qtyInput.value = Math.min(listing.remainingCount, Math.max(1, Math.ceil(listing.remainingCount / 2)));
        document.getElementById('req-arrival').value = listing.pickupWindow?.startTime || '17:00';
        document.getElementById('req-note').value = '';
        document.getElementById('modal-req-listing-summary').innerHTML = `
          <strong>${escapeHtml(listing.title)}</strong><br>
          <span class="muted">
            Remaining: ${escapeHtml(listing.remainingCount)} ${escapeHtml(listing.quantityUnit)} ·
            Area: ${escapeHtml(listing.area)} ·
            Window: ${escapeHtml(listing.pickupWindow?.date || '')} ${escapeHtml(listing.pickupWindow?.startTime || '')}–${escapeHtml(listing.pickupWindow?.endTime || '')}
          </span>
        `;
        openModal('modal-request');
        return;
      }

      if (e.target.closest('[data-manage-listing]') || e.target.closest('[data-open-requests]')) {
        switchView('requests');
        return;
      }

      const respondBtn = e.target.closest('[data-respond-req]');
      if (respondBtn) {
        const reqId = respondBtn.dataset.respondReq;
        const action = respondBtn.dataset.respondAction;
        const req = state.snapshot.requests.find((r) => r.id === reqId);
        if (!req) return;

        document.getElementById('resp-request-id').value = req.id;
        document.getElementById('resp-action').value = action;
        document.getElementById('resp-note').value = '';
        document.getElementById('modal-resp-title').textContent =
          action === 'approve' ? 'Approve Food Request' : 'Decline Food Request';
        document.getElementById('btn-resp-confirm').textContent =
          action === 'approve' ? 'Approve & Share Pickup Details' : 'Decline Request';
        document.getElementById('modal-resp-summary').innerHTML = `
          <strong>${escapeHtml(req.recipient?.name || 'Group')}</strong> requested
          <strong>${escapeHtml(req.requestedCount)} ${escapeHtml(req.listingUnit)}</strong> of
          ${escapeHtml(req.listingTitle)}.
        `;
        document.getElementById('resp-privacy-hint').textContent =
          action === 'approve'
            ? 'Approving shares your exact pickup address, instructions, and phone number with this recipient.'
            : 'Declining keeps your exact pickup address and phone number private.';
        openModal('modal-respond');
        return;
      }

      const coordBtn = e.target.closest('[data-open-coord]');
      if (coordBtn) {
        renderCoordinationModal(coordBtn.dataset.openCoord);
        return;
      }

      const completeBtn = e.target.closest('[data-complete-req]');
      if (completeBtn) {
        const reqId = completeBtn.dataset.completeReq;
        const req = state.snapshot.requests.find((r) => r.id === reqId);
        if (state.currentUser?.role === 'recipient' && req?.requiresHandoverPin) {
          document.getElementById('pin-request-id').value = req.id;
          document.getElementById('pin-code-input').value = '';
          document.getElementById('modal-pin-summary').innerHTML = `
            <strong>${escapeHtml(req.listingTitle)}</strong> · ${escapeHtml(req.requestedCount)} ${escapeHtml(req.listingUnit)}<br>
            <span class="muted">Donor: ${escapeHtml(req.donor?.name || 'Donor')}</span>
          `;
          openModal('modal-handover-pin');
          document.getElementById('pin-code-input').focus();
          return;
        }
        try {
          await db.markRequestCompleted(reqId, state.currentUser.id);
          await refreshState();
          showToast('Pickup marked as completed!');
        } catch (err) {
          showToast(err.message, true);
        }
        return;
      }

      const cancelReqBtn = e.target.closest('[data-cancel-req]');
      if (cancelReqBtn) {
        try {
          await db.cancelRequestByRecipient(cancelReqBtn.dataset.cancelReq, state.currentUser.id);
          await refreshState();
          showToast('Request cancelled.');
        } catch (err) {
          showToast(err.message, true);
        }
        return;
      }

      const cancelListingBtn = e.target.closest('[data-cancel-listing]');
      if (cancelListingBtn) {
        try {
          await db.cancelListing(cancelListingBtn.dataset.cancelListing, state.currentUser.id);
          await refreshState();
          showToast('Listing closed.');
        } catch (err) {
          showToast(err.message, true);
        }
      }
    });

    // Filters
    ['filter-search', 'filter-category', 'filter-storage', 'filter-status', 'filter-verified-only'].forEach(
      (id) => {
        const el = document.getElementById(id);
        el.addEventListener('input', renderListings);
        el.addEventListener('change', () => {
          if (id === 'filter-category') {
            document.querySelectorAll('[data-cat-pill]').forEach((p) => {
              p.classList.toggle('is-active', p.dataset.catPill === el.value);
            });
          }
          renderListings();
        });
      }
    );

    document.getElementById('admin-search').addEventListener('input', renderAdminView);

    document.getElementById('admin-action-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.currentUser || state.currentUser.role !== 'admin') return;
      const kind = document.getElementById('admin-act-kind').value;
      const targetId = document.getElementById('admin-act-target-id').value;
      const op = document.getElementById('admin-act-op').value;
      const reason = document.getElementById('admin-act-reason').value;

      try {
        if (kind === 'user') {
          await db.adminSetAccountStatus(state.currentUser.id, targetId, { status: op, reason });
        } else if (kind === 'listing') {
          await db.adminModerateListing(state.currentUser.id, targetId, { action: op, reason });
        } else if (kind === 'request') {
          await db.adminInterveneRequest(state.currentUser.id, targetId, { action: op, reason });
        } else if (kind === 'report') {
          await db.adminResolveReport(state.currentUser.id, targetId, {
            decision: op,
            reason,
            suspendDonor: op === 'confirm_fake'
          });
        }
        closeModal('modal-admin-action');
        await refreshState();
        showToast('Admin action recorded.');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Food photo proof input & dropzone
    async function handleSelectedPhotoFile(file) {
      if (!file) return;
      try {
        const dataUrl = await compressImageToDataUrl(file);
        state.pendingPhotoDataUrl = dataUrl;
        document.getElementById('post-photo-preview').src = dataUrl;
        document.getElementById('post-photo-preview-wrap').hidden = false;
      } catch (err) {
        state.pendingPhotoDataUrl = null;
        document.getElementById('post-photo-preview-wrap').hidden = true;
        showToast(err.message, true);
      }
    }

    document.getElementById('post-photo-input').addEventListener('change', async (e) => {
      await handleSelectedPhotoFile(e.target.files?.[0]);
    });

    const dropzone = document.getElementById('photo-dropzone');
    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('is-dragover');
    });
    dropzone.addEventListener('dragleave', () => {
      dropzone.classList.remove('is-dragover');
    });
    dropzone.addEventListener('drop', async (e) => {
      e.preventDefault();
      dropzone.classList.remove('is-dragover');
      await handleSelectedPhotoFile(e.dataTransfer?.files?.[0]);
    });

    document.getElementById('btn-clear-photo').addEventListener('click', () => {
      state.pendingPhotoDataUrl = null;
      document.getElementById('post-photo-input').value = '';
      document.getElementById('post-photo-preview-wrap').hidden = true;
    });

    // Report listing submit
    document.getElementById('report-listing-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.currentUser) return;
      try {
        const res = await db.reportListing(state.currentUser.id, {
          listingId: document.getElementById('report-listing-id').value,
          reason: document.getElementById('report-reason').value,
          details: document.getElementById('report-details').value
        });
        closeModal('modal-report');
        await refreshState();
        showToast(
          res.autoHeld
            ? 'Report submitted. Listing has been placed under coordinator review.'
            : 'Report submitted to network coordinators.'
        );
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Verify Handover PIN submit
    document.getElementById('handover-pin-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.currentUser) return;
      try {
        await db.markRequestCompleted(
          document.getElementById('pin-request-id').value,
          state.currentUser.id,
          document.getElementById('pin-code-input').value
        );
        closeModal('modal-handover-pin');
        await refreshState();
        showToast('Handover PIN verified — pickup completed!');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Post food form
    document.getElementById('post-food-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.currentUser) return;
      const dietary = Array.from(document.querySelectorAll('input[name="dietary"]:checked')).map(
        (cb) => cb.value
      );

      try {
        await db.createListing(state.currentUser.id, {
          title: document.getElementById('post-title').value,
          category: document.getElementById('post-category').value,
          quantityCount: document.getElementById('post-qty').value,
          quantityUnit: document.getElementById('post-unit').value,
          description: document.getElementById('post-description').value,
          storage: document.getElementById('post-storage').value,
          bestBefore: document.getElementById('post-best-before').value,
          allergens: document.getElementById('post-allergens').value,
          dietary,
          safetyNote: document.getElementById('post-safety-note').value,
          pickupDate: document.getElementById('post-date').value,
          startTime: document.getElementById('post-start').value,
          endTime: document.getElementById('post-end').value,
          area: document.getElementById('post-area').value,
          exactAddress: document.getElementById('post-address').value,
          pickupInstructions: document.getElementById('post-instructions').value,
          photoDataUrl: state.pendingPhotoDataUrl,
          photoSource: 'file_upload',
          safetyAttested: document.getElementById('post-attestation').checked
        });

        e.target.reset();
        state.pendingPhotoDataUrl = null;
        document.getElementById('post-photo-preview-wrap').hidden = true;
        document.getElementById('post-date').value = new Date().toISOString().slice(0, 10);
        document.getElementById('post-unit').value = 'servings';
        document.getElementById('post-start').value = '16:00';
        document.getElementById('post-end').value = '19:00';

        await refreshState();
        switchView('browse');
        showToast('Surplus food listing published!');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Request food modal submit
    document.getElementById('request-food-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.currentUser) return;
      try {
        await db.createRequest(state.currentUser.id, {
          listingId: document.getElementById('req-listing-id').value,
          requestedCount: document.getElementById('req-qty').value,
          proposedArrival: document.getElementById('req-arrival').value,
          pickupNote: document.getElementById('req-note').value
        });
        closeModal('modal-request');
        await refreshState();
        showToast('Food request sent to donor!');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Respond request modal submit
    document.getElementById('respond-request-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.currentUser) return;
      try {
        const action = document.getElementById('resp-action').value;
        await db.respondToRequest(
          document.getElementById('resp-request-id').value,
          state.currentUser.id,
          {
            action,
            responseNote: document.getElementById('resp-note').value
          }
        );
        closeModal('modal-respond');
        await refreshState();
        showToast(action === 'approve' ? 'Request approved and pickup details unlocked!' : 'Request declined.');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Coordination message submit (delegated)
    document.addEventListener('submit', async (e) => {
      if (e.target.id !== 'coord-msg-form') return;
      e.preventDefault();
      if (!state.currentUser) return;
      const reqId = e.target.dataset.reqId;
      const input = document.getElementById('coord-msg-input');
      try {
        await db.addCoordinationMessage(reqId, state.currentUser.id, input.value);
        input.value = '';
        await refreshState();
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Auth tabs
    document.querySelectorAll('.auth-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        setAuthMode(tab.dataset.authMode);
      });
    });

    document.getElementById('reg-role').addEventListener('change', updateRegisterKindOptions);

    // Register
    document.getElementById('register-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await db.registerUser({
          role: document.getElementById('reg-role').value,
          donorKind: document.getElementById('reg-kind').value,
          name: document.getElementById('reg-name').value,
          phone: document.getElementById('reg-phone').value,
          neighborhood: document.getElementById('reg-neighborhood').value,
          orgNote: document.getElementById('reg-note').value,
          password: document.getElementById('reg-password').value
        });
        e.target.reset();
        updateRegisterKindOptions();
        await refreshState();
        showToast('Account created! Confirm your phone number with an OTP below.');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Login
    document.getElementById('login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const user = await db.loginWithPhone({
          phone: document.getElementById('login-phone').value,
          password: document.getElementById('login-password').value
        });
        e.target.reset();
        await refreshState();
        if (user.role === 'admin') {
          switchView('admin');
        } else {
          switchView('browse');
        }
        showToast(`Signed in as ${user.name}`);
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Logout
    document.getElementById('btn-logout').addEventListener('click', async () => {
      await db.logout();
      document.getElementById('otp-verify-row').hidden = true;
      await refreshState();
      switchView('browse');
      showToast('Signed out.');
    });

    // Profile update
    document.getElementById('profile-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.currentUser) return;
      try {
        await db.updateProfile(state.currentUser.id, {
          name: document.getElementById('prof-name').value,
          donorKind: document.getElementById('prof-kind').value,
          neighborhood: document.getElementById('prof-neighborhood').value,
          orgNote: document.getElementById('prof-note').value
        });
        await refreshState();
        showToast('Profile updated.');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Send OTP
    document.getElementById('btn-send-otp').addEventListener('click', async () => {
      if (!state.currentUser) return;
      try {
        const phoneVal = document.getElementById('otp-phone-input').value;
        const otp = await db.requestOtp(state.currentUser.id, phoneVal);
        document.getElementById('otp-verify-row').hidden = false;
        document.getElementById('otp-code-input').value = '';
        document.getElementById('otp-code-input').focus();

        const banner = document.getElementById('sms-sim-banner');
        if (otp.delivery === 'sms' || !otp.code) {
          banner.hidden = true;
          showToast(`SMS verification code sent to ${otp.phone}. Check your phone.`);
        } else {
          document.getElementById('sms-sim-text').textContent =
            `Local preview only (no SMS server): code for ${otp.phone} is ${otp.code} (valid 10 min).`;
          banner.hidden = false;
        }
        await refreshState();
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Verify OTP
    document.getElementById('btn-verify-otp').addEventListener('click', async () => {
      if (!state.currentUser) return;
      try {
        const code = document.getElementById('otp-code-input').value;
        await db.verifyOtp(state.currentUser.id, code);
        document.getElementById('otp-verify-row').hidden = true;
        document.getElementById('sms-sim-banner').hidden = true;
        await refreshState();
        showToast('Phone number confirmed via OTP!');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // First-time Admin setup (disappears once created)
    document.getElementById('setup-admin-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const admin = await db.setupInitialAdmin({
          name: document.getElementById('setup-admin-name').value,
          phone: document.getElementById('setup-admin-phone').value,
          password: document.getElementById('setup-admin-password').value,
          setupKey: document.getElementById('setup-admin-key').value
        });
        e.target.reset();
        await refreshState();
        switchView('admin');
        showToast(`Coordinator account created for ${admin.name}.`);
      } catch (err) {
        showToast(err.message, true);
      }
    });
  }

  async function init() {
    document.getElementById('post-date').value = new Date().toISOString().slice(0, 10);
    updateRegisterKindOptions();
    bindEvents();
    await db.init();
    db = window.FoodNetworkDB;
    await refreshState();
    if (location.hash === '#admin-setup' && !state.snapshot.meta?.hasAdmin && !state.currentUser) {
      switchView('account');
      document.getElementById('first-admin-setup-box').open = true;
    } else {
      switchView('browse');
    }
  }

  init().catch((err) => {
    console.error(err);
    showToast('Failed to initialize database.', true);
  });
})();
