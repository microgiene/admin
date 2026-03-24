const auth = firebase.auth();
const db = firebase.firestore();

let currentUser = null;
let currentUserProfile = null;
let currentTicketRow = null;
let allTickets = [];
let refreshInterval = null;
let firestoreCache = {}; // 성능 최적화: Firestore 데이터 캐싱
let cacheLoadedAt = 0;
let currentTicketTab = 'active'; // 'active' | 'done'
let isFetchingTickets = false; // 티켓 다중 로드 방지
let lastSheetsCount = -1; // 시트 기반 새 문의 알림용 기준 카운트

// ===== 인증 상태 감지 =====
auth.onAuthStateChanged(async (user) => {
  if (user) {
    currentUser = user;
    const doc = await db.collection('users').doc(user.uid).get();
    if (doc.exists) {
      currentUserProfile = doc.data();
      renderUserInfo();
      showDashboard();
      startFirestoreListener(); // 실시간 상태 동기화 
      loadTickets(); // 구글 시트 1회 로드
      refreshInterval = setInterval(loadTickets, 60000); // 1분 단위로 새 티켓 확인
    }
  } else {
    currentUser = null;
    currentUserProfile = null;
    clearInterval(refreshInterval);
    if (firestoreUnsubscribe) { firestoreUnsubscribe(); firestoreUnsubscribe = null; }
    document.getElementById('authScreen').style.display = 'flex';
    document.getElementById('dashboard').style.display = 'none';
  }
});

// ===== Firestore 실시간 동기화 (다중 접속 처리) =====
let firestoreUnsubscribe = null;
function startFirestoreListener() {
  if (firestoreUnsubscribe) firestoreUnsubscribe();
  firestoreUnsubscribe = db.collection('tickets').onSnapshot(snap => {
    let changed = false;
    snap.docChanges().forEach(change => {
      const d = change.doc;
      const id = d.id;
      const data = d.data();
      if (change.type === 'added' || change.type === 'modified') {
        firestoreCache[id] = data;
        changed = true;
        // 현재 표출 중인 allTickets에도 즉시 반영
        const idx = allTickets.findIndex(t => String(t.id || t.date + t.company) === id);
        if (idx !== -1) {
          if (data.status) allTickets[idx].status = data.status;
          if (data.urgency) allTickets[idx].urgency = data.urgency;
          if (data.assignee !== undefined) allTickets[idx].assignee = data.assignee;
          if (data.assigneeName) allTickets[idx].assigneeName = data.assigneeName;
          if (data.deleted) allTickets[idx].deleted = true;
        }
      } else if (change.type === 'removed') {
        delete firestoreCache[id];
        changed = true;
        const idx = allTickets.findIndex(t => String(t.id || t.date + t.company) === id);
        if (idx !== -1) allTickets[idx].deleted = true;
      }
    });
    
    if (changed && allTickets.length > 0) {
      allTickets = allTickets.filter(t => !t.deleted);
      renderTickets();
      renderStats();
      
      // 모달이 열려있다면 즉시 최신화 (동시접속 시 내가 보고있는 화면 실시간 변경)
      if (currentTicketRow && document.getElementById('ticketModal').style.display === 'flex') {
         const currentId = String(currentTicketRow.id || (currentTicketRow.date + currentTicketRow.company));
         const fs = firestoreCache[currentId];
         if (fs) {
           if (fs.status) document.getElementById('mStatus').value = fs.status;
           if (fs.urgency) document.getElementById('mUrgency').value = fs.urgency;
           if (fs.assignee !== undefined) document.getElementById('mAssignee').value = fs.assignee;
           if (fs.assigneeName) document.getElementById('mAssigneeName').value = fs.assigneeName;
           if (fs.deleted) document.getElementById('ticketModal').style.display = 'none';
         }
      }
    }
  }, err => console.error('Firestore 실시간 리스너 에러:', err));
}

// ===== 브라우저 알림 권한 요청 =====
function requestNotificationPermission() {
  if ('Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission();
  }
}

function showBrowserNotification(title, body) {
  if ('Notification' in window && Notification.permission === 'granted') {
    new Notification(title, { body, icon: '' });
  }
}

// ===== 구글 드라이브 URL → 썸네일 URL 변환 =====
function driveUrlToThumbnail(url) {
  const match = url.match(/\/d\/([a-zA-Z0-9_-]+)/) ||
                url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (match) return `https://drive.google.com/thumbnail?id=${match[1]}&sz=w300`;
  return null;
}

// ===== 이미지 라이트박스 =====
function openLightbox(src) {
  const lb = document.createElement('div');
  lb.className = 'img-lightbox';
  lb.innerHTML = `<img src="${src}">`;
  lb.onclick = () => lb.remove();
  document.body.appendChild(lb);
}


// ===== 닉네임 미리보기 =====
function updateNicknamePreview() {
  const dept = document.getElementById('regDept').value;
  const name = document.getElementById('regName').value.trim();
  const preview = document.getElementById('nicknamePreview');
  if (preview) preview.textContent = (dept || '부서') + ' ' + (name || '홍길동');
}

// ===== 탭 전환 =====
function switchTab(tab) {
  document.querySelectorAll('.auth-tab').forEach((t, i) => {
    t.classList.toggle('active', (i === 0 && tab === 'login') || (i === 1 && tab === 'register'));
  });
  document.getElementById('loginForm').style.display = tab === 'login' ? 'block' : 'none';
  document.getElementById('registerForm').style.display = tab === 'register' ? 'block' : 'none';
}

// ===== 로그인 =====
async function login() {
  const email = document.getElementById('loginEmail').value.trim();
  const pw = document.getElementById('loginPassword').value;
  const errEl = document.getElementById('loginError');
  errEl.textContent = '';
  try {
    await auth.signInWithEmailAndPassword(email, pw);
  } catch (e) {
    errEl.textContent = '이메일 또는 비밀번호가 올바르지 않습니다.';
  }
}

// ===== 회원가입 =====
async function register() {
  const dept = document.getElementById('regDept').value;
  const name = document.getElementById('regName').value.trim();
  const email = document.getElementById('regEmail').value.trim();
  const pw = document.getElementById('regPassword').value;
  const code = document.getElementById('regInviteCode').value;
  const errEl = document.getElementById('registerError');
  errEl.textContent = '';

  if (!dept || !name || !email || !pw) { errEl.textContent = '모든 항목을 입력해주세요.'; return; }
  if (code !== INVITE_CODE) { errEl.textContent = '초대코드가 올바르지 않습니다.'; return; }
  if (pw.length < 6) { errEl.textContent = '비밀번호는 6자 이상이어야 합니다.'; return; }

  try {
    const cred = await auth.createUserWithEmailAndPassword(email, pw);
    await db.collection('users').doc(cred.user.uid).set({
      dept, name, nickname: dept + ' ' + name, email,
      createdAt: new Date().toISOString()
    });
  } catch (e) {
    if (e.code === 'auth/email-already-in-use') errEl.textContent = '이미 등록된 이메일입니다.';
    else errEl.textContent = '가입 중 오류가 발생했습니다: ' + e.message;
  }
}

function logout() {
  if (confirm('로그아웃 하시겠습니까?')) auth.signOut();
}

function showDashboard() {
  document.getElementById('authScreen').style.display = 'none';
  document.getElementById('dashboard').style.display = 'flex';
  requestNotificationPermission();
}

// ===== 사용자 정보 렌더링 =====
function renderUserInfo() {
  if (!currentUserProfile) return;
  document.getElementById('userNickname').textContent = currentUserProfile.nickname;
  document.getElementById('userDept').textContent = currentUserProfile.dept;
  document.getElementById('userAvatar').textContent = currentUserProfile.name.charAt(0);
  const avatarEl = document.getElementById('commentAvatar');
  const whoTextEl = document.getElementById('commentWhoText');
  if (avatarEl) avatarEl.textContent = currentUserProfile.name.charAt(0);
  if (whoTextEl) whoTextEl.textContent = currentUserProfile.nickname;
}

// ===== 뷰 전환 =====
function showView(view) {
  document.getElementById('viewTickets').style.display = view === 'tickets' ? 'block' : 'none';
  document.getElementById('viewCases').style.display = view === 'cases' ? 'block' : 'none';
  document.getElementById('viewStats').style.display = view === 'stats' ? 'block' : 'none';
  document.querySelectorAll('.nav-item').forEach((el, i) => {
    el.classList.toggle('active',
      (i === 0 && view === 'tickets') || (i === 1 && view === 'cases') || (i === 2 && view === 'stats'));
  });
  if (view === 'stats') renderStats();
  if (view === 'cases') searchCases();
}

// ===== 티켓 탭 전환 =====
function setTicketTab(tab) {
  currentTicketTab = tab;
  document.getElementById('tabActive').classList.toggle('active', tab === 'active');
  document.getElementById('tabDone').classList.toggle('active', tab === 'done');
  renderTickets();
}

// ===== 티켓 로드 =====
async function loadTickets() {
  if (isFetchingTickets) return;
  isFetchingTickets = true;
  
  const refreshBtn = document.querySelector('.btn-refresh');
  if (refreshBtn) refreshBtn.innerHTML = '🔄 로딩 중...';

  try {
    const res = await fetch(GOOGLE_SCRIPT_URL + '?action=getTickets');
    const data = await res.json();
    
    const currentCount = (data.tickets || []).length;
    
    // 새 접수 브라우저 알림 (기존 allTickets 기준에서 lastSheetsCount 기준으로 변경하여 오작동 방지)
    if (lastSheetsCount !== -1 && currentCount > lastSheetsCount) {
      showBrowserNotification(
        '📋 새 문의가 접수됐습니다!',
        `${currentCount - lastSheetsCount}건이 새로 들어왔습니다.`
      );
    }
    lastSheetsCount = currentCount;

    allTickets = (data.tickets || []).map(t => {
      const id = String(t.id || (t.date + t.company));
      const fs = firestoreCache[id];
      if (fs) {
        if (fs.status) t.status = fs.status;
        if (fs.urgency) t.urgency = fs.urgency;
        if (fs.assignee !== undefined) t.assignee = fs.assignee;
        if (fs.assigneeName) t.assigneeName = fs.assigneeName;
        if (fs.deleted) t.deleted = true;
      }
      return t;
    }).filter(t => !t.deleted); // deleted 티켓 제외

    renderTickets();
    renderStats();
  } catch (e) {
    console.error('티켓 로드 실패:', e);
    loadTicketsFromFirestore();
  } finally {
    isFetchingTickets = false;
    if (refreshBtn) refreshBtn.innerHTML = '🔄 새로고침';
  }
}

async function loadTicketsFromFirestore() {
  try {
    const snap = await db.collection('tickets').orderBy('createdAt', 'desc').get();
    allTickets = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderTickets();
    renderStats();
  } catch (e) { console.error('Firestore 로드 실패:', e); }
}

// ===== 티켓 렌더링 =====
function renderTickets() {
  const searchEl = document.getElementById('searchInput');
  const searchText = searchEl ? searchEl.value.trim().toLowerCase() : '';
  const tbody = document.getElementById('ticketTableBody');

  let filtered = allTickets.filter(t => {
    const status = t.status || '미처리';
    const tabOk = currentTicketTab === 'active' ? status !== '완료' : status === '완료';
    const searchOk = !searchText ||
      (t.company || '').toLowerCase().includes(searchText) ||
      (t.product || '').toLowerCase().includes(searchText) ||
      (t.code || '').toLowerCase().includes(searchText) ||
      (t.inquiry || '').toLowerCase().includes(searchText) ||
      (t.lot || '').toLowerCase().includes(searchText);
    return tabOk && searchOk;
  });

  // 탭 카운트 업데이트
  const activeCount = allTickets.filter(t => (t.status || '미처리') !== '완료').length;
  const doneCount = allTickets.filter(t => t.status === '완료').length;
  document.getElementById('countActive').textContent = activeCount;
  document.getElementById('countDone').textContent = doneCount;

  if (filtered.length === 0) {
    const msg = searchText ? `"${searchText}" 검색 결과가 없습니다.` : '해당 상태의 문의가 없습니다.';
    tbody.innerHTML = `<tr><td colspan="6" class="empty-row">${msg}</td></tr>`;
    return;
  }

  // 긴급→주의→일반, 같은 긴급도는 최신순
  const urgencyOrder = { '긴급': 0, '주의': 1, '일반': 2 };
  filtered.sort((a, b) => {
    const uDiff = (urgencyOrder[a.urgency||'일반']||2) - (urgencyOrder[b.urgency||'일반']||2);
    if (uDiff !== 0) return uDiff;
    return new Date(b.date||0) - new Date(a.date||0);
  });

  tbody.innerHTML = filtered.map(t => {
    const ticketId = String(t.id || (t.date + t.company));
    const status = t.status || '미처리';
    const urgency = t.urgency || '일반';
    const assignee = t.assignee || '';
    const assigneeName = t.assigneeName || '';
    const assigneeDisplay = assignee
      ? `<span class="badge-dept">${assignee}</span>${assigneeName ? ' ' + assigneeName : ''}`
      : '<span style="color:#94a3b8;font-size:12px;">미배정</span>';
    const summary = (t.inquiry || '').substring(0, 35) + ((t.inquiry || '').length > 35 ? '...' : '');
    const urgencyLabel = urgency === '긴급' ? '🔴 긴급' : urgency === '주의' ? '🟡 주의' : '🟢 일반';
    return `
      <tr class="ticket-row">
        <td onclick="openTicket(${JSON.stringify(t).replace(/"/g, '&quot;')})"><span class="badge-urgency urgency-${urgency}">${urgencyLabel}</span></td>
        <td style="font-size:12px;color:#64748b;" onclick="openTicket(${JSON.stringify(t).replace(/"/g, '&quot;')})">${t.date || '-'}</td>
        <td onclick="openTicket(${JSON.stringify(t).replace(/"/g, '&quot;')})"><strong>${t.company || '-'}</strong></td>
        <td style="font-size:13px;" onclick="openTicket(${JSON.stringify(t).replace(/"/g, '&quot;')})">${t.product || '-'}<br><small style="color:#94a3b8;">${t.code || ''}</small></td>
        <td style="font-size:13px;color:#475569;" onclick="openTicket(${JSON.stringify(t).replace(/"/g, '&quot;')})">${summary}</td>
        <td onclick="openTicket(${JSON.stringify(t).replace(/"/g, '&quot;')})">${assigneeDisplay}</td>
        <td onclick="openTicket(${JSON.stringify(t).replace(/"/g, '&quot;')})"><span class="badge-status badge-${status}">${status}</span></td>
        <td style="text-align:center;">
          <button onclick="deleteTicketById('${ticketId.replace(/'/g, '\\\'')}','${(t.company||'').replace(/'/g,'\\\'')}')"
            style="padding:3px 10px;background:#fee2e2;color:#dc2626;border:1px solid #fca5a5;border-radius:6px;font-size:11px;cursor:pointer;">삭제</button>
        </td>
      </tr>`;
  }).join('');
}

// ===== 통계 =====
function renderStats() {
  const total = allTickets.length;
  const pending = allTickets.filter(t => (t.status || '미처리') === '미처리').length;
  const inProgress = allTickets.filter(t => t.status === '처리중').length;
  const done = allTickets.filter(t => t.status === '완료').length;
  document.getElementById('statTotal').textContent = total;
  document.getElementById('statPending').textContent = pending;
  document.getElementById('statInProgress').textContent = inProgress;
  document.getElementById('statDone').textContent = done;
}

// ===== 티켓 상세 모달 =====
async function openTicket(ticket) {
  currentTicketRow = ticket;
  const ticketId = String(ticket.id || (ticket.date + ticket.company));

  // Firestore 캐시에서 최신값 반영
  const fs = firestoreCache[ticketId];
  if (fs) {
    if (fs.status) ticket.status = fs.status;
    if (fs.assignee !== undefined) ticket.assignee = fs.assignee;
    if (fs.assigneeName) ticket.assigneeName = fs.assigneeName;
  }

  document.getElementById('modalTitle').textContent = ticket.company + ' · ' + (ticket.product || '');
  document.getElementById('modalTicketId').textContent = ticket.date || '';
  document.getElementById('mCompany').textContent = ticket.company || '-';
  document.getElementById('mContact').textContent = ticket.contactName || '-';
  document.getElementById('mEmail').textContent = ticket.email || '-';
  document.getElementById('mEmail').href = 'mailto:' + (ticket.email || '');
  document.getElementById('mPhone').textContent = ticket.phoneNumber || '-';
  document.getElementById('mProduct').textContent = (ticket.product || '-') + (ticket.code ? ` (${ticket.code})` : '');
  document.getElementById('mLot').textContent = ticket.lot || '-';
  document.getElementById('mDate').textContent = ticket.date || '-';
  document.getElementById('mInquiry').textContent = ticket.inquiry || '-';
  document.getElementById('mStatus').value = ticket.status || '미처리';
  document.getElementById('mUrgency').value = ticket.urgency || '일반';
  document.getElementById('mAssignee').value = ticket.assignee || '';
  document.getElementById('mAssigneeName').value = ticket.assigneeName || '';

  // 첨부파일 + 이미지 미리보기
  const filesEl = document.getElementById('mFiles');
  if (ticket.files && ticket.files.trim()) {
    const fileLines = ticket.files.split('\n').filter(f => f.trim());
    const linkHtml = fileLines.map((url, i) =>
      `<a href="${url.trim()}" target="_blank" class="file-link">📎 첨부파일 ${i + 1}</a>`
    ).join('');
    const thumbHtml = fileLines.map(url => {
      const thumbSrc = driveUrlToThumbnail(url.trim());
      return thumbSrc ? `<img src="${thumbSrc}" class="img-preview-item" onclick="openLightbox('${thumbSrc}')" onerror="this.style.display='none'">` : '';
    }).join('');
    filesEl.innerHTML = linkHtml + (thumbHtml ? `<div class="img-preview-grid">${thumbHtml}</div>` : '');
    document.getElementById('mFilesSection').style.display = 'block';
  } else {
    document.getElementById('mFilesSection').style.display = 'none';
  }

  document.getElementById('resolutionText').value = '';
  loadResolution(ticketId);
  loadComments(ticketId);
  document.getElementById('ticketModal').style.display = 'flex';
}

function closeModal(e) {
  if (e.target === document.getElementById('ticketModal'))
    document.getElementById('ticketModal').style.display = 'none';
}

// ===== 티켓 삭제 (소프트 삭제 - Firestore에 deleted:true 표시) =====
async function deleteTicket() {
  if (!currentTicketRow) return;
  const ticketId = String(currentTicketRow.id || (currentTicketRow.date + currentTicketRow.company));
  if (!confirm(`"${currentTicketRow.company}" 문의를 삭제할까요?\n(구글 시트 원본은 유지됩니다)`)) return;
  try {
    await db.collection('tickets').doc(ticketId).set({ deleted: true }, { merge: true });
    firestoreCache[ticketId] = { ...(firestoreCache[ticketId] || {}), deleted: true };
    allTickets = allTickets.filter(t => String(t.id || t.date + t.company) !== ticketId);
    renderTickets();
    renderStats();
    document.getElementById('ticketModal').style.display = 'none';
    alert('🗑️ 삭제되었습니다.');
  } catch (e) { alert('삭제 실패: ' + e.message); }
}

// ===== 목록에서 직접 삭제 =====
async function deleteTicketById(ticketId, company) {
  if (!confirm(`"${company}" 문의를 삭제할까요?\n(구글 시트 원본은 유지됩니다)`)) return;
  try {
    await db.collection('tickets').doc(ticketId).set({ deleted: true }, { merge: true });
    firestoreCache[ticketId] = { ...(firestoreCache[ticketId] || {}), deleted: true };
    allTickets = allTickets.filter(t => String(t.id || t.date + t.company) !== ticketId);
    renderTickets();
    renderStats();
  } catch (e) { alert('삭제 실패: ' + e.message); }
}



// ===== 상태 업데이트 =====
async function updateStatus() {
  const newStatus = document.getElementById('mStatus').value;
  if (!currentTicketRow) return;
  const ticketId = String(currentTicketRow.id || (currentTicketRow.date + currentTicketRow.company));
  try {
    await db.collection('tickets').doc(ticketId).set({
      ...currentTicketRow, status: newStatus,
      updatedAt: new Date().toISOString(), updatedBy: currentUserProfile.nickname
    }, { merge: true });
    currentTicketRow.status = newStatus;
    firestoreCache[ticketId] = { ...(firestoreCache[ticketId] || {}), status: newStatus };
    const idx = allTickets.findIndex(t => String(t.id || t.date + t.company) === ticketId);
    if (idx !== -1) allTickets[idx].status = newStatus;
    renderTickets();
    renderStats();
    alert('✅ 상태가 저장되었습니다.');

    // 완료 시 사례 자동 등록
    if (newStatus === '완료') {
      const resolution = document.getElementById('resolutionText').value.trim();
      if (resolution) await registerCase(currentTicketRow, resolution);
    }
  } catch (e) { console.error('상태 업데이트 실패:', e); }
}

// ===== 긴급도 업데이트 =====
async function updateUrgency() {
  const newUrgency = document.getElementById('mUrgency').value;
  if (!currentTicketRow) return;
  const ticketId = String(currentTicketRow.id || (currentTicketRow.date + currentTicketRow.company));
  try {
    await db.collection('tickets').doc(ticketId).set({ urgency: newUrgency }, { merge: true });
    currentTicketRow.urgency = newUrgency;
    firestoreCache[ticketId] = { ...(firestoreCache[ticketId] || {}), urgency: newUrgency };
    const idx = allTickets.findIndex(t => String(t.id || t.date + t.company) === ticketId);
    if (idx !== -1) allTickets[idx].urgency = newUrgency;
    renderTickets();
    alert('✅ 긴급도가 저장되었습니다.');
  } catch (e) { console.error('긴급도 업데이트 실패:', e); }
}

// ===== 담당자 업데이트 =====
async function updateAssignee() {
  const newAssignee = document.getElementById('mAssignee').value;
  const newAssigneeName = document.getElementById('mAssigneeName').value.trim();
  if (!currentTicketRow) return;
  const ticketId = String(currentTicketRow.id || (currentTicketRow.date + currentTicketRow.company));
  try {
    await db.collection('tickets').doc(ticketId).set({
      assignee: newAssignee, assigneeName: newAssigneeName, updatedAt: new Date().toISOString()
    }, { merge: true });
    currentTicketRow.assignee = newAssignee;
    currentTicketRow.assigneeName = newAssigneeName;
    firestoreCache[ticketId] = { ...(firestoreCache[ticketId] || {}), assignee: newAssignee, assigneeName: newAssigneeName };
    const idx = allTickets.findIndex(t => String(t.id || t.date + t.company) === ticketId);
    if (idx !== -1) { allTickets[idx].assignee = newAssignee; allTickets[idx].assigneeName = newAssigneeName; }
    renderTickets();
    alert('✅ 담당팀/담당자가 저장되었습니다.');
  } catch (e) { console.error('담당자 업데이트 실패:', e); }
}

// ===== 최종 처리방안 저장 =====
async function saveResolution() {
  const text = document.getElementById('resolutionText').value.trim();
  if (!currentTicketRow) return;
  const ticketId = String(currentTicketRow.id || (currentTicketRow.date + currentTicketRow.company));
  try {
    await db.collection('tickets').doc(ticketId).set({
      resolution: text, resolvedAt: new Date().toISOString(), resolvedBy: currentUserProfile.nickname
    }, { merge: true });
    firestoreCache[ticketId] = { ...(firestoreCache[ticketId] || {}), resolution: text };
    
    // 상태가 '완료'인 경우 유사사례 DB도 즉시 업데이트
    if ((currentTicketRow.status || '미처리') === '완료') {
      await registerCase(currentTicketRow, text);
    }

    // 구글 시트에도 처리방안 기록
    saveResolutionToSheet(ticketId, text);
    alert('✅ 최종 처리방안이 저장되었습니다.');
  } catch (e) { alert('저장 실패: ' + e.message); }
}

// ===== 구글 시트에 처리방안 기록 =====
// 티켓 ID가 row_N 형식이면 N번째 데이터행에 처리방안 컬럼을 업데이트
function saveResolutionToSheet(ticketId, resolution) {
  const rowMatch = String(ticketId).match(/^row_(\d+)$/);
  if (!rowMatch) return; // row_N 형식이 아니면 시트 업데이트 불가
  const rowIndex = parseInt(rowMatch[1]); // 1-based 데이터 행 인덱스
  const params = new URLSearchParams({
    action: 'updateResolution',
    row: rowIndex,
    resolution: resolution,
    resolvedBy: currentUserProfile ? currentUserProfile.nickname : ''
  });
  fetch(GOOGLE_SCRIPT_URL + '?' + params.toString())
    .then(() => console.log('구글 시트 처리방안 기록 완료'))
    .catch(e => console.error('시트 기록 실패:', e));
}

async function loadResolution(ticketId) {
  try {
    const doc = await db.collection('tickets').doc(String(ticketId)).get();
    if (doc.exists && doc.data().resolution)
      document.getElementById('resolutionText').value = doc.data().resolution;
  } catch (e) { }
}

// ===== 코멘트 =====
async function loadComments(ticketId) {
  const listEl = document.getElementById('commentList');
  listEl.innerHTML = '<div style="color:#94a3b8;font-size:13px;">로딩 중...</div>';
  try {
    const snap = await db.collection('tickets').doc(String(ticketId))
      .collection('comments').orderBy('createdAt', 'asc').get();
    if (snap.empty) {
      listEl.innerHTML = '<div style="color:#94a3b8;font-size:13px;text-align:center;">아직 코멘트가 없습니다.</div>';
      return;
    }
    listEl.innerHTML = snap.docs.map(d => {
      const c = d.data();
      return `<div class="comment-item">
        <div class="comment-meta">
          <span class="comment-author">${c.author || '-'}</span>
          <span class="comment-badge">${c.dept || ''}</span>
          <span class="comment-time">${c.createdAt ? new Date(c.createdAt).toLocaleString() : ''}</span>
        </div>
        <div class="comment-text">${c.text}</div>
      </div>`;
    }).join('');
  } catch (e) {
    listEl.innerHTML = '<div style="color:#ef4444;font-size:13px;">코멘트 로드 실패</div>';
  }
}

async function addComment() {
  const text = document.getElementById('commentText').value.trim();
  if (!text || !currentTicketRow) return;
  const ticketId = String(currentTicketRow.id || (currentTicketRow.date + currentTicketRow.company));
  try {
    await db.collection('tickets').doc(ticketId).set({
      ...currentTicketRow, status: currentTicketRow.status || '미처리'
    }, { merge: true });
    await db.collection('tickets').doc(ticketId).collection('comments').add({
      text, author: currentUserProfile.nickname, dept: currentUserProfile.dept,
      uid: currentUser.uid, createdAt: new Date().toISOString()
    });
    document.getElementById('commentText').value = '';
    await loadComments(ticketId);
  } catch (e) { alert('코멘트 등록 실패: ' + e.message); }
}

// ===== 유사사례 DB 등록 (티켓ID 기반 덕어쓰기 → 추가문의 시 자동 업데이트) =====
async function registerCase(ticket, resolution) {
  const ticketId = String(ticket.id || (ticket.date + ticket.company));
  try {
    await db.collection('cases').doc(ticketId).set({
      product: ticket.product || '',
      code: ticket.code || '',
      lot: ticket.lot || '',
      inquiry: ticket.inquiry || '',
      resolution: resolution,
      company: ticket.company || '',
      contactName: ticket.contactName || '',
      phoneNumber: ticket.phoneNumber || '',
      updatedAt: new Date().toISOString(),
      resolvedBy: currentUserProfile ? currentUserProfile.nickname : '시스템',
      source: 'ticket',
      keywords: [ticket.product, ticket.code, ticket.company, ticket.contactName, ticket.inquiry]
        .filter(Boolean).join(' ').toLowerCase()
    }, { merge: true });
    console.log('사례 등록/업데이트 완료:', ticketId);
  } catch (e) { console.error('사례 등록 실패:', e); }
}

// ===== Q&A 초기 데이터 Firestore 등록 =====
async function importQAData() {
  if (!confirm('접수 홈페이지의 Q&A 가이드 데이터를 유사사례 DB에 등록합니다.\n이미 등록된 경우 중복 추가됩니다. 계속할까요?')) return;
  if (typeof qaData === 'undefined') { alert('Q&A 데이터가 로드되지 않았습니다.'); return; }

  let count = 0;
  for (const qa of qaData) {
    try {
      await db.collection('cases').add({
        product: '',
        inquiry: qa.q || '',
        resolution: qa.a ? qa.a.replace(/<[^>]*>/g, '') : '', // HTML 태그 제거
        source: 'qa_guide',
        resolvedAt: new Date().toISOString(),
        resolvedBy: '시스템(초기등록)',
        keywords: (qa.q || '').toLowerCase()
      });
      count++;
    } catch (e) { console.error('등록 실패:', qa, e); }
  }
  alert(`✅ ${count}개의 Q&A 가이드가 유사사례 DB에 등록되었습니다!`);
  searchCases();
}

// ===== 유사사례 검색 =====
async function searchCases() {
  const query = (document.getElementById('caseSearchInput')?.value || '').trim().toLowerCase();
  const listEl = document.getElementById('caseList');
  if (!query) {
    listEl.innerHTML = '<div style="color:#94a3b8;text-align:center;padding:40px;">검색어를 입력하면 유사 사례가 표시됩니다.</div>';
    return;
  }

  listEl.innerHTML = '<div style="color:#94a3b8;text-align:center;padding:20px;">검색 중...</div>';
  try {
    const snap = await db.collection('cases').get();
    const results = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(c => 
        (c.keywords || '').includes(query) ||
        (c.company || '').toLowerCase().includes(query) ||
        (c.contactName || '').toLowerCase().includes(query) ||
        (c.inquiry || '').toLowerCase().includes(query) ||
        (c.product || '').toLowerCase().includes(query) ||
        (c.resolution || '').toLowerCase().includes(query));

    if (results.length === 0) {
      listEl.innerHTML = `<div style="color:#94a3b8;text-align:center;padding:40px;">"${query}"에 해당하는 사례가 없습니다.</div>`;
      return;
    }

    listEl.innerHTML = results.map(c => `
      <div class="case-card" id="case-${c.id}">
        <div class="case-card-header">
          <span class="case-badge">${c.product || c.code || '일반'}</span>
          ${c.company ? `<span style="font-size:12px;color:#64748b;">${c.company}</span>` : ''}
          <span class="case-source">${c.source === 'qa_guide' ? '📚 Q&A 가이드' : '🎫 처리 완료 티켓'} · ${c.resolvedAt || c.updatedAt ? new Date(c.resolvedAt || c.updatedAt).toLocaleDateString() : ''}</span>
          <button onclick="deleteCase('${c.id}')" style="margin-left:auto;padding:3px 10px;background:#fee2e2;color:#dc2626;border:1px solid #fca5a5;border-radius:6px;font-size:11px;cursor:pointer;">🗑️ 삭제</button>
        </div>
        <div class="case-question">Q. ${c.inquiry || '(문의내용 없음)'}</div>
        <div class="case-answer">📋 ${c.resolution || '(처리방안 없음)'}</div>
      </div>`).join('');
  } catch (e) {
    listEl.innerHTML = '<div style="color:#ef4444;text-align:center;padding:20px;">검색 중 오류가 발생했습니다.</div>';
  }
}

// ===== 유사사례 삭제 =====
async function deleteCase(caseId) {
  if (!confirm('이 사례를 삭제할까요?')) return;
  try {
    await db.collection('cases').doc(caseId).delete();
    const el = document.getElementById('case-' + caseId);
    if (el) el.remove();
    alert('🗑️ 사례가 삭제되었습니다.');
  } catch (e) { alert('삭제 실패: ' + e.message); }
}

