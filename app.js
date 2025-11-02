/* app.js - NeoNotes simplified (localStorage only, small thumbnails) */

/* ============================
   CONFIG & STORAGE KEYS
   ============================ */
const NOTES_KEY = 'neonotes.v1.notes';
const DRAFT_KEY = 'neonotes.v1.draft';
const SETTINGS_KEY = 'neonotes.v1.settings';
const MAX_THUMB_WIDTH = 800; // compress to this width (px)
const JPEG_QUALITY = 0.75;

/* ============================
   STATE
   ============================ */
let notes = []; // array of note objects
let editingId = null; // id of note being edited
let autosaveTimer = null;

/* ============================
   HELPERS
   ============================ */
const $ = sel => document.querySelector(sel);
const readJSON = key => {
  try { return JSON.parse(localStorage.getItem(key)) || []; } catch { return []; }
};
const saveJSON = (key, obj) => localStorage.setItem(key, JSON.stringify(obj));

function uid(){
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2,9);
}
function nowISO(){
  const d = new Date();
  // local datetime-local formatting
  const pad = n => String(n).padStart(2,'0');
  const yyyy = d.getFullYear();
  const mm = pad(d.getMonth()+1);
  const dd = pad(d.getDate());
  const hh = pad(d.getHours());
  const min = pad(d.getMinutes());
  return `${yyyy}-${mm}-${dd}T${hh}:${min}`;
}

/* ============================
   IMAGE PROCESSING (resize -> base64)
   ============================ */
function imageFileToThumbnail(file) {
  return new Promise((res, rej) => {
    const img = new Image();
    const fr = new FileReader();
    fr.onload = () => {
      img.onload = () => {
        const scale = Math.min(1, MAX_THUMB_WIDTH / img.width);
        const w = Math.round(img.width * scale);
        const h = Math.round(img.height * scale);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        // convert to JPEG to reduce size
        const dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
        res(dataUrl);
      };
      img.onerror = rej;
      img.src = fr.result;
    };
    fr.onerror = rej;
    fr.readAsDataURL(file);
  });
}

/* ============================
   STORAGE
   ============================ */
function loadNotes(){
  notes = readJSON(NOTES_KEY);
  renderNotes();
}
function saveNotes(){
  saveJSON(NOTES_KEY, notes);
  updateStats();
}

/* ============================
   RENDER
   ============================ */
function renderNotes(filterText='') {
  const grid = $('#notesGrid');
  grid.innerHTML = '';
  const filtered = notes
    .slice()
    .sort((a,b) => {
      // pinned to top, then modified desc
      if ((b.pinned?1:0) !== (a.pinned?1:0)) return (b.pinned?1:0) - (a.pinned?1:0);
      return (b.dateModified || 0) - (a.dateModified || 0);
    })
    .filter(n => {
      if (!filterText) return true;
      const q = filterText.toLowerCase();
      return (n.title||'').toLowerCase().includes(q) || (n.content||'').toLowerCase().includes(q);
    });

  for (const n of filtered) {
    const card = document.createElement('article');
    card.className = 'note-card';
    // image if present
    if (n.imageThumb) {
      const img = document.createElement('img');
      img.className = 'note-thumb';
      img.loading = 'lazy';
      img.src = n.imageThumb;
      card.appendChild(img);
    }
    const title = document.createElement('div');
    title.className = 'note-title';
    title.textContent = n.title || '(untitled)';
    card.appendChild(title);

    const preview = document.createElement('div');
    preview.className = 'note-preview';
    preview.textContent = n.encrypted ? '🔒 Encrypted note' : (n.content ? n.content.slice(0,140).replace(/\n/g,' ') : '');
    card.appendChild(preview);

    const meta = document.createElement('div');
    meta.className = 'note-meta';
    const dt = new Date(n.dateModified || n.dateCreated || Date.now());
    meta.innerHTML = `<span>${dt.toLocaleString()}</span><span>${n.pinned ? '📌' : ''}${n.encrypted ? '🔒' : ''}</span>`;
    card.appendChild(meta);

    // actions
    const actions = document.createElement('div');
    actions.className = 'card-actions';

    const openBtn = document.createElement('button');
    openBtn.className = 'icon-btn';
    openBtn.title = 'Open/Edit';
    openBtn.innerText = '✏️';
    openBtn.onclick = () => openEditModal(n.id);
    actions.appendChild(openBtn);

    const pinBtn = document.createElement('button');
    pinBtn.className = 'icon-btn';
    pinBtn.title = n.pinned ? 'Unpin' : 'Pin';
    pinBtn.innerText = n.pinned ? '📍' : '📌';
    pinBtn.onclick = () => {
      n.pinned = !n.pinned;
      n.dateModified = Date.now();
      saveNotes(); renderNotes($('#searchInput').value);
    };
    actions.appendChild(pinBtn);

    const lockBtn = document.createElement('button');
    lockBtn.className = 'icon-btn';
    lockBtn.title = n.encrypted ? 'Unlock' : 'Encrypt';
    lockBtn.innerText = n.encrypted ? '🔓' : '🔒';
    lockBtn.onclick = async () => {
      if (n.encrypted) {
        const pwd = prompt('Enter password to decrypt this note:');
        if (!pwd) return alert('Password required.');
        try {
          await decryptNoteWithPassword(n.id, pwd);
          saveNotes(); renderNotes($('#searchInput').value);
          alert('Note decrypted (temporary). Save to keep decrypted.');
        } catch (e) {
          alert('Decrypt failed. Wrong password?');
        }
      } else {
        const pwd = prompt('Enter a password to encrypt this note (will remove plaintext):');
        if (!pwd) return;
        try {
          await encryptNoteWithPassword(n.id, pwd);
          saveNotes(); renderNotes($('#searchInput').value);
          alert('Note encrypted.');
        } catch (e) {
          alert('Encryption failed: ' + e.message);
        }
      }
    };
    actions.appendChild(lockBtn);

    const delBtn = document.createElement('button');
    delBtn.className = 'icon-btn';
    delBtn.title = 'Delete';
    delBtn.innerText = '🗑️';
    delBtn.onclick = () => confirmAction(`Delete note "${n.title || ''}"?`, () => {
      notes = notes.filter(x => x.id !== n.id);
      saveNotes(); renderNotes($('#searchInput').value);
    });
    actions.appendChild(delBtn);

    card.appendChild(actions);
    grid.appendChild(card);
  }
  updateStats();
}

/* ============================
   STATS
   ============================ */
function updateStats(){
  $('#noteCount').textContent = `Notes: ${notes.length}`;
  $('#pinnedCount').textContent = `Pinned: ${notes.filter(n=>n.pinned).length}`;
}

/* ============================
   MODAL CONTROLS
   ============================ */
function openNewModal(){
  editingId = null;
  $('#modalTitle').textContent = 'New Note';
  $('#noteTitle').value = '';
  $('#noteContent').value = '';
  $('#noteDatetime').value = nowISO();
  $('#noteImage').value = '';
  $('#imagePreview').classList.add('hidden');
  $('#removeImage').classList.add('hidden');
  $('#notePassword').value = '';
  $('#noteModal').classList.remove('hidden');
  $('#noteTitle').focus();
  restoreDraftIfAny();
}

function openEditModal(id){
  const n = notes.find(x => x.id === id);
  if (!n) return alert('Note not found');
  editingId = id;
  $('#modalTitle').textContent = 'Edit Note';
  $('#noteTitle').value = n.title || '';
  $('#noteContent').value = n.encrypted ? '' : (n.content || '');
  $('#noteDatetime').value = n.userDate || nowISO();
  $('#notePassword').value = '';
  if (n.imageThumb) {
    $('#imagePreview').classList.remove('hidden');
    $('#imagePreview').innerHTML = `<img src="${n.imageThumb}" alt="thumb">`;
    $('#removeImage').classList.remove('hidden');
  } else {
    $('#imagePreview').classList.add('hidden');
    $('#removeImage').classList.add('hidden');
  }
  $('#noteModal').classList.remove('hidden');
}

/* ============================
   SAVE / AUTOSAVE
   ============================ */
async function saveFromModal(encrypt=false) {
  const title = $('#noteTitle').value.trim();
  const content = $('#noteContent').value;
  const userDate = $('#noteDatetime').value || nowISO();
  const password = $('#notePassword').value || null;

  // image handling
  let imageThumb = null;
  if ($('#imagePreview').dataset.file) {
    // If a new file was selected, we stored base64 in dataset
    imageThumb = $('#imagePreview').dataset.file;
  } else if (editingId) {
    const old = notes.find(n => n.id === editingId);
    imageThumb = old ? old.imageThumb : null;
  }

  if (!title && !content && !imageThumb) {
    alert('Please add a title, content, or image.');
    return;
  }

  let note;
  if (editingId) {
    note = notes.find(n => n.id === editingId);
    if (!note) { alert('Note missing'); return; }
  } else {
    note = { id: uid(), dateCreated: Date.now(), pinned:false, encrypted:false };
    notes.unshift(note); // new on top
  }

  // update fields
  note.title = title;
  note.content = content;
  note.userDate = userDate;
  note.imageThumb = imageThumb;
  note.dateModified = Date.now();

  // encryption if requested
  if (encrypt) {
    if (!password) return alert('Provide a password to encrypt.');
    try {
      await encryptNoteWithPassword(note.id, password);
    } catch (e) {
      alert('Encryption failed: ' + e.message);
      return;
    }
  }

  saveNotes();
  $('#noteModal').classList.add('hidden');
  clearDraft();
  renderNotes($('#searchInput').value);
}

/* DRAFT autosave logic (debounced) */
function scheduleDraftSave() {
  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    const draft = {
      title: $('#noteTitle').value,
      content: $('#noteContent').value,
      userDate: $('#noteDatetime').value,
      imageThumb: $('#imagePreview').dataset.file || null,
      editingId
    };
    localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    // console.log('Draft saved');
  }, 1200);
}
function restoreDraftIfAny(){
  const raw = localStorage.getItem(DRAFT_KEY);
  if (!raw) return;
  try {
    const d = JSON.parse(raw);
    if (!d) return;
    if (d.title) $('#noteTitle').value = d.title;
    if (d.content) $('#noteContent').value = d.content;
    if (d.userDate) $('#noteDatetime').value = d.userDate;
    if (d.imageThumb) {
      $('#imagePreview').dataset.file = d.imageThumb;
      $('#imagePreview').innerHTML = `<img src="${d.imageThumb}" alt="thumb">`;
      $('#imagePreview').classList.remove('hidden');
      $('#removeImage').classList.remove('hidden');
    }
  } catch {}
}
function clearDraft(){ localStorage.removeItem(DRAFT_KEY); }

/* ============================
   FILE IMPORT/EXPORT
   ============================ */
function exportNotes(){
  const data = JSON.stringify(notes, null, 2);
  const blob = new Blob([data], {type:'application/json'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = 'neonotes_backup.json';
  document.body.appendChild(a); a.click();
  a.remove(); URL.revokeObjectURL(url);
}
function importNotesFile(file){
  const fr = new FileReader();
  fr.onload = () => {
    try {
      const imported = JSON.parse(fr.result);
      if (!Array.isArray(imported)) throw new Error('Invalid format');
      // merge but avoid id collisions - generate new ids if same id exists
      for (const it of imported) {
        let newid = it.id;
        if (notes.some(n => n.id === newid)) newid = uid();
        notes.push({...it, id:newid});
      }
      saveNotes(); renderNotes($('#searchInput').value);
      alert('Import completed');
    } catch (e) { alert('Import failed: ' + e.message); }
  };
  fr.onerror = () => alert('File read error');
  fr.readAsText(file);
}

/* ============================
   CONFIRM ACTION
   ============================ */
function confirmAction(text, onYes){
  $('#confirmText').textContent = text;
  $('#confirmModal').classList.remove('hidden');
  $('#confirmYes').onclick = () => { $('#confirmModal').classList.add('hidden'); onYes(); };
  $('#confirmNo').onclick = () => { $('#confirmModal').classList.add('hidden'); };
}

/* ============================
   ENCRYPT / DECRYPT (Web Crypto AES-GCM)
   stores ciphertext (base64) in note.cipher and clears plaintext fields
   NOTE: password must be remembered; there is no server recovery.
   ============================ */
async function deriveKey(password, salt) {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({
    name: 'PBKDF2',
    salt: salt,
    iterations: 120000,
    hash: 'SHA-256'
  }, baseKey, { name: 'AES-GCM', length: 256 }, true, ['encrypt','decrypt']);
}
function bufToBase64(buf){ return btoa(String.fromCharCode(...new Uint8Array(buf))); }
function base64ToBuf(b64){ const bin = atob(b64); const arr = new Uint8Array(bin.length); for(let i=0;i<bin.length;i++) arr[i]=bin.charCodeAt(i); return arr.buffer; }

async function encryptNoteWithPassword(id, password) {
  const note = notes.find(n => n.id === id);
  if (!note) throw new Error('Note missing');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt);
  // pack plaintext data
  const payload = JSON.stringify({
    title: note.title, content: note.content, imageThumb: note.imageThumb, userDate: note.userDate, pinned: note.pinned
  });
  const enc = new TextEncoder();
  const cipherBuf = await crypto.subtle.encrypt({name:'AES-GCM', iv}, key, enc.encode(payload));
  note.cipher = {
    data: bufToBase64(cipherBuf),
    iv: bufToBase64(iv.buffer),
    salt: bufToBase64(salt.buffer)
  };
  // remove plaintext fields
  delete note.title; delete note.content; delete note.imageThumb; delete note.userDate;
  note.encrypted = true;
  note.dateModified = Date.now();
  saveNotes();
}
async function decryptNoteWithPassword(id, password) {
  const note = notes.find(n => n.id === id);
  if (!note || !note.encrypted || !note.cipher) throw new Error('Note not encrypted or missing');
  const salt = base64ToBuf(note.cipher.salt);
  const iv = base64ToBuf(note.cipher.iv);
  const key = await deriveKey(password, new Uint8Array(salt));
  const cipherBuf = base64ToBuf(note.cipher.data);
  let plainBuf;
  try {
    plainBuf = await crypto.subtle.decrypt({name:'AES-GCM', iv: new Uint8Array(iv)}, key, cipherBuf);
  } catch (e) {
    throw new Error('Decryption failed');
  }
  const dec = new TextDecoder();
  const payload = JSON.parse(dec.decode(plainBuf));
  note.title = payload.title;
  note.content = payload.content;
  note.imageThumb = payload.imageThumb;
  note.userDate = payload.userDate;
  note.pinned = payload.pinned || false;
  note.encrypted = false;
  delete note.cipher;
  note.dateModified = Date.now();
  saveNotes();
}

/* ============================
   UI EVENTS binding
   ============================ */
function bindUI(){
  $('#newNoteBtn').addEventListener('click', openNewModal);
  $('#closeModal').addEventListener('click', ()=> $('#noteModal').classList.add('hidden'));
  $('#cancelBtn').addEventListener('click', ()=> $('#noteModal').classList.add('hidden'));
  $('#nowBtn').addEventListener('click', ()=> $('#noteDatetime').value = nowISO());

  $('#saveNoteBtn').addEventListener('click', ()=> saveFromModal(false));
  $('#encryptNoteBtn').addEventListener('click', ()=> saveFromModal(true));

  $('#noteContent').addEventListener('input', scheduleDraftSave);
  $('#noteTitle').addEventListener('input', scheduleDraftSave);
  $('#noteDatetime').addEventListener('input', scheduleDraftSave);

  $('#noteImage').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const thumb = await imageFileToThumbnail(f);
      $('#imagePreview').dataset.file = thumb;
      $('#imagePreview').innerHTML = `<img src="${thumb}" alt="preview">`;
      $('#imagePreview').classList.remove('hidden');
      $('#removeImage').classList.remove('hidden');
      scheduleDraftSave();
    } catch (err) { alert('Image error: ' + err.message); }
  });
  $('#removeImage').addEventListener('click', () => {
    delete $('#imagePreview').dataset.file;
    $('#imagePreview').classList.add('hidden');
    $('#imagePreview').innerHTML = '';
    $('#noteImage').value = '';
    $('#removeImage').classList.add('hidden');
    scheduleDraftSave();
  });

  $('#exportBtn').addEventListener('click', exportNotes);
  $('#importBtn').addEventListener('click', ()=> $('#importFile').click());
  $('#importFile').addEventListener('change', (e) => {
    const f = e.target.files[0];
    if (f) importNotesFile(f);
    e.target.value = '';
  });

  $('#searchInput').addEventListener('input', (e)=> renderNotes(e.target.value));

  // confirm modal already wired in confirmAction

  // keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (e.key === 'N' || e.key === 'n') { if (!isInputActive()) openNewModal(); }
    if (e.key === '/') { if (!isInputActive()) { e.preventDefault(); $('#searchInput').focus(); } }
    if (e.key === 'Escape') {
      $('#noteModal').classList.add('hidden');
      $('#confirmModal').classList.add('hidden');
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==='s') {
      if (!$('#noteModal').classList.contains('hidden')) {
        e.preventDefault();
        saveFromModal(false);
      }
    }
  });

  // theme select
  $('#themeSelect').value = (readJSON(SETTINGS_KEY).theme) || 'futuristic';
  applyTheme($('#themeSelect').value);
  $('#themeSelect').addEventListener('change', (e)=> {
    applyTheme(e.target.value);
    const s = readJSON(SETTINGS_KEY) || {};
    s.theme = e.target.value;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  });
}

/* helper to know if typing in input */
function isInputActive(){
  const el = document.activeElement;
  return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
}

function applyTheme(name){
  document.body.setAttribute('data-theme', name);
}

/* ============================
   INIT
   ============================ */
(function init(){
  bindUI();
  notes = readJSON(NOTES_KEY) || [];
  const settings = readJSON(SETTINGS_KEY);
  if (settings && settings.theme) applyTheme(settings.theme);
  renderNotes();
})();
