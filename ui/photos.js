'use strict';
// Goal photos (see server/photos.js). app.js calls photoIcon() for each square and
// photoSection() in the goal sheets; everything else about photos is in this file.
// Uses h, toast and present from app.js, which loads after this file (only called at runtime).

const PHOTO_MAX_SIDE = 1600;
const PHOTO_MAX_PER_GOAL = 400; // same as MAX_PER_GOAL in server/photos.js
const PHOTO_MAX_PER_LOGIN = 500; // same as MAX_PER_LOGIN in server/photos.js; only mentioned once reached
const PHOTO_PREVIEW_SIDE = 360; // the preview's shorter side: sharp in a grid tile on a phone
const PHOTO_ROOMY_UP_TO = 10; // goals with more photos than this get smaller tiles
const PHOTO_COLLAPSED_TILES = 24; // tiles shown before "Show all": 6 rows of 4

// Whether you've reached PHOTO_MAX_PER_LOGIN, as of the server's latest answer.
let photosFull = false;
function notePhotosFull(data) {
  if (typeof data.photosFull === 'boolean') photosFull = data.photosFull;
}

// The small camera in a square's bottom-left corner when the goal has photos.
function photoIcon(sq) {
  if (!sq.photos || !sq.photos.length) return null;
  return h('span.photo-icon', { 'aria-hidden': 'true' });
}

// Shrinks a picked photo to at most 1600px and re-encodes it as JPEG. Drawing it onto a
// canvas also drops everything but the pixels, including the GPS location phones record.
// Returns the photo and a small preview of it.
async function shrinkPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const longer = Math.max(img.naturalWidth, img.naturalHeight);
    const shorter = Math.min(img.naturalWidth, img.naturalHeight);
    const full = await drawJpeg(img, img.naturalWidth, img.naturalHeight, Math.min(1, PHOTO_MAX_SIDE / longer), 0.85);
    // The second limit keeps very long photos (panoramas) from making a big preview.
    const preview = await drawJpeg(img, img.naturalWidth, img.naturalHeight,
      Math.min(1, PHOTO_PREVIEW_SIDE / shorter, PHOTO_PREVIEW_SIDE * 3 / longer), 0.75);
    return { full, preview };
  } catch (e) {
    throw new Error('That photo couldn’t be read. Please try another.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function drawJpeg(img, width, height, scale, quality) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
  canvas.width = canvas.height = 0; // free its memory now: phones run out when adding hundreds
  if (!blob) throw new Error('That photo couldn’t be read. Please try another.');
  return blob;
}

// Sends the photo and its preview together: the photo, then the preview's bytes.
async function uploadPhoto(card, sq, { full, preview }) {
  const res = await fetch(`/api/cards/${card.userId}/squares/${sq.position}/photos?preview=${preview.size}`, {
    method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: new Blob([full, preview], { type: 'image/jpeg' }),
  });
  const data = await res.json().catch(() => ({}));
  notePhotosFull(data);
  if (!res.ok) throw new Error(data.error || 'The photo didn’t upload. Please try again.');
  return data.photos;
}

// Full-screen viewer: tap the photo or use the arrows for the next one.
function openPhotoViewer(ids, start) {
  let i = start;
  const img = h('img.viewer-img', { alt: '' });
  const count = h('span.viewer-count');
  const show = () => { img.src = `/api/photos/${ids[i]}`; count.textContent = ids.length > 1 ? `${i + 1} / ${ids.length}` : ''; };
  const step = (d) => { i = (i + d + ids.length) % ids.length; show(); };
  const close = () => { viewer.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    if (e.key === 'ArrowRight') step(1);
    if (e.key === 'ArrowLeft') step(-1);
  };
  const viewer = h('div.viewer', { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Photo' },
    h('button.viewer-close', { type: 'button', 'aria-label': 'Close', onclick: close }, '×'),
    img,
    ids.length > 1 ? h('div.viewer-nav',
      h('button', { type: 'button', 'aria-label': 'Previous photo', onclick: () => step(-1) }, '‹'),
      count,
      h('button', { type: 'button', 'aria-label': 'Next photo', onclick: () => step(1) }, '›')) : null);
  img.addEventListener('click', () => (ids.length > 1 ? step(1) : close()));
  document.addEventListener('keydown', onKey, true);
  show();
  document.body.append(viewer);
}

// Uploads in progress, by goal. They keep going when the goal's sheet is closed; `view` is the
// sheet currently showing that goal's photos.
const photoUploads = new Map();
const uploadKey = (card, sq) => `${card.userId}/${sq.position}`;
const photosUploading = (card) => [...photoUploads.keys()].some((k) => k.startsWith(`${card.userId}/`));
window.addEventListener('beforeunload', (e) => { if (photoUploads.size) e.preventDefault(); });

async function addPhotos(card, sq, files, pickedCount, view) {
  const key = uploadKey(card, sq);
  const job = { total: files.length, tried: 0, view };
  photoUploads.set(key, job);
  let added = 0;
  let failure = '';
  for (const file of files) {
    job.view.progress(job);
    let photo;
    try { photo = await shrinkPhoto(file); } catch (e) { failure = e.message; } // skip it, keep going
    if (photo) {
      try {
        job.view.added(await uploadPhoto(card, sq, photo));
        added++;
      } catch (e) { failure = e.message; break; }
    }
    job.tried++;
  }
  photoUploads.delete(key);
  let message = '';
  if (added < files.length) message = files.length > 1 ? `Added ${added} of ${files.length} photos. ${failure}` : failure;
  else if (pickedCount > files.length) message = `A goal can have up to ${PHOTO_MAX_PER_GOAL} photos, so only the first ${added} were added.`;
  // At the limit the sheet already says so under the photos; don't repeat it there.
  job.view.finished(photosFull ? message.replace(failure, '').trim() : message);
  // Problems are shown in the goal's sheet; pop them up only if that isn't on screen.
  if (!message) toast(added > 1 ? 'Photos added' : 'Photo added');
  else if (!job.view.onScreen()) toast(message);
}

// The photos part of a goal sheet. editable: the card's owner (add/remove).
// onChange(ids) is called after a photo is added or removed.
// The grid shows previews; tapping one opens the full photo. Up to PHOTO_ROOMY_UP_TO photos: three
// across. More than that: four across, with only the first few rows shown until you ask for all.
function photoSection(sq, card, { editable = false, onChange } = {}) {
  let ids = sq.photos || [];
  if (!editable && !ids.length) return null;
  let showAll = false;
  const box = h('div.photos');
  const error = h('div.error');
  const input = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
  // The "Add photo" tile: after your photos in a small grid, first in a big one so it's easy to reach.
  const addLabel = h('span', 'Add photo');
  const addTile = h('button.photo-add', { type: 'button', onclick: () => input.click() }, h('span.photo-add-icon', { 'aria-hidden': 'true' }), addLabel);

  // Each photo's tile is made once and reused, so adding photos doesn't reload the others.
  const tiles = new Map();
  const tileFor = (id, n) => {
    if (!tiles.has(id)) {
      const open = h('button.thumb', { type: 'button', onclick: () => openPhotoViewer(ids, ids.indexOf(id)) },
        // loading must come before src, or Safari starts loading at once and then loads it again.
        h('img', { loading: 'lazy', decoding: 'async', alt: '', src: `/api/photos/${id}?size=small` }));
      const remove = editable ? h('button.thumb-remove', { type: 'button', onclick: async () => {
        if (!confirm('Remove this photo?')) return;
        try { update((await api(`/photos/${id}`, {}, 'DELETE')).photos); } catch (e) { toast(e.message); }
      } }, '×') : null;
      tiles.set(id, { el: h('div.photo-thumb', open, remove), open, remove });
    }
    const t = tiles.get(id);
    t.open.setAttribute('aria-label', `Open photo ${n + 1}`);
    if (t.remove) t.remove.setAttribute('aria-label', `Remove photo ${n + 1}`);
    return t.el;
  };

  const update = (next) => { ids = next; sq.photos = next; draw(); if (onChange) onChange(next); };
  const draw = () => {
    const many = ids.length > PHOTO_ROOMY_UP_TO;
    const canAdd = editable && !photosFull && ids.length < PHOTO_MAX_PER_GOAL;
    const room = PHOTO_COLLAPSED_TILES - (canAdd ? 1 : 0);
    const collapsed = many && !showAll && ids.length > room;
    const photos = (collapsed ? ids.slice(0, room) : ids).map((id, n) => tileFor(id, n));
    const add = canAdd ? addTile : null;
    box.replaceChildren(...present([
      photos.length || add ? h(many ? 'div.photo-grid.many' : 'div.photo-grid', ...(many ? [add, ...photos] : [...photos, add])) : null,
      collapsed ? h('button.btn.secondary.photo-all', { type: 'button', onclick: () => { showAll = true; draw(); } }, `Show all ${ids.length} photos`) : null,
      editable && (ids.length || !photosFull) ? h('p.hint.photo-count', ids.length ? `${ids.length} of ${PHOTO_MAX_PER_GOAL}` : 'Show how it’s going') : null,
      editable && photosFull ? h('p.hint.photo-full', `You’ve reached the limit of ${PHOTO_MAX_PER_LOGIN} photos. Remove some to add more.`) : null,
      editable ? error : null,
    ]));
  };

  const key = uploadKey(card, sq);
  const view = {
    added: update,
    onScreen: () => box.isConnected && !document.getElementById('sheet').hidden,
    progress(job) {
      addTile.disabled = true;
      addLabel.textContent = job.total > 1 ? `Uploading ${job.tried + 1} of ${job.total}…` : 'Uploading…';
    },
    finished(message) {
      addTile.disabled = false;
      addLabel.textContent = 'Add photo';
      error.textContent = message;
      draw();
    },
  };
  // Reopened while photos are still being added: show that upload's progress here.
  const running = editable && photoUploads.get(key);
  if (running) { running.view = view; view.progress(running); }

  input.addEventListener('change', () => {
    const picked = [...input.files];
    input.value = '';
    const files = picked.slice(0, PHOTO_MAX_PER_GOAL - ids.length);
    if (!files.length || photoUploads.has(key)) return;
    error.textContent = '';
    addPhotos(card, sq, files, picked.length, view);
  });

  draw();
  return h('div.photo-section', h('h4', 'Photos'), box, input);
}
