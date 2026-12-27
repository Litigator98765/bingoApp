'use strict';
// Goal photos (see server/photos.js). app.js calls photoIcon() for each square and
// photoSection() in the goal sheets; everything else about photos is in this file.
// Uses h, toast and present from app.js, which loads after this file (only called at runtime).

const PHOTO_MAX_SIDE = 1600;
const PHOTO_MAX_PER_GOAL = 6; // same as MAX_PER_GOAL in server/photos.js

// The small camera in a square's bottom-left corner when the goal has photos.
function photoIcon(sq) {
  if (!sq.photos || !sq.photos.length) return null;
  return h('span.photo-icon', { 'aria-hidden': 'true' });
}

// Shrinks a picked photo to at most 1600px and re-encodes it as JPEG. Drawing it onto a
// canvas also drops everything but the pixels, including the GPS location phones record.
async function shrinkPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    if (!blob) throw new Error('That photo couldn’t be read. Please try another.');
    return blob;
  } catch (e) {
    throw new Error(e.message && e.message.startsWith('That') ? e.message : 'That photo couldn’t be read. Please try another.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function uploadPhoto(card, sq, blob) {
  const res = await fetch(`/api/cards/${card.userId}/squares/${sq.position}/photos`, {
    method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob,
  });
  const data = await res.json().catch(() => ({}));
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

// The photos part of a goal sheet. editable: the card's owner (add/remove).
// onChange(ids) is called after a photo is added or removed.
function photoSection(sq, card, { editable = false, onChange } = {}) {
  let ids = sq.photos || [];
  if (!editable && !ids.length) return null;
  const box = h('div.photos');
  const error = h('div.error');
  const input = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
  // The "Add photo" tile: the next square in the grid after your photos, until the goal has the most allowed.
  const addLabel = h('span', 'Add photo');
  const addTile = h('button.photo-add', { type: 'button', onclick: () => input.click() }, h('span.photo-add-icon', { 'aria-hidden': 'true' }), addLabel);

  const update = (next) => { ids = next; sq.photos = next; draw(); if (onChange) onChange(next); };
  const draw = () => {
    box.replaceChildren(...present([
      ids.length || editable ? h('div.photo-grid', ...ids.map((id, n) => h('div.photo-thumb',
        h('button.thumb', { type: 'button', 'aria-label': `Open photo ${n + 1}`, onclick: () => openPhotoViewer(ids, n) },
          h('img', { src: `/api/photos/${id}`, alt: '', loading: 'lazy' })),
        editable ? h('button.thumb-remove', { type: 'button', 'aria-label': `Remove photo ${n + 1}`, onclick: async () => {
          if (!confirm('Remove this photo?')) return;
          try { update((await api(`/photos/${id}`, {}, 'DELETE')).photos); } catch (e) { toast(e.message); }
        } }, '×') : null)),
        editable && ids.length < PHOTO_MAX_PER_GOAL ? addTile : null) : null,
      editable ? h('p.hint.photo-count', ids.length ? `${ids.length} of ${PHOTO_MAX_PER_GOAL}` : 'Show how it’s going') : null,
      editable ? error : null,
    ]));
  };

  input.addEventListener('change', async () => {
    const picked = [...input.files];
    input.value = '';
    const files = picked.slice(0, PHOTO_MAX_PER_GOAL - ids.length);
    if (!files.length) return;
    error.textContent = '';
    addTile.disabled = true;
    try {
      for (const [n, file] of files.entries()) {
        addLabel.textContent = files.length > 1 ? `Uploading ${n + 1} of ${files.length}…` : 'Uploading…';
        update(await uploadPhoto(card, sq, await shrinkPhoto(file)));
      }
      if (picked.length > files.length) error.textContent = `A goal can have up to ${PHOTO_MAX_PER_GOAL} photos, so only the first ${files.length} were added.`;
      else toast(files.length > 1 ? 'Photos added' : 'Photo added');
    } catch (e) {
      error.textContent = e.message;
    } finally {
      addTile.disabled = false;
      addLabel.textContent = 'Add photo';
    }
  });

  draw();
  return h('div.photo-section', h('h4', 'Photos'), box, input);
}
