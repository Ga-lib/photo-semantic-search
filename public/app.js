const $ = (id) => document.getElementById(id);
const PHOTO_EDGE = 2048;
const PREVIEW_EDGE = 640;

let password = '';
let api = '/api'; // The demo uses /api/demo, which has its own sample photos.
let cursor = null;
let photos = new Map();
let view = 0; // Goes up whenever the grid changes, so late answers are ignored.
let urls = [];
let opened = null;
let uploading = false;

async function request(path, options = {}) {
  let response;
  try {
    response = await fetch(path, { ...options, headers: { ...options.headers, 'X-App-Password': password } });
  } catch {
    throw new Error('Could not reach the server. Check your connection and try again.');
  }
  if (response.ok) return response;
  const data = await response.json().catch(() => ({}));
  throw new Error(data.error || `The request failed (${response.status}).`);
}

const getJson = async (path, options) => (await request(path, options)).json();

function setStatus(text, isError = false, id = 'status') {
  $(id).textContent = text;
  $(id).classList.toggle('error', isError);
}

/* Sign in */

async function enter() {
  setStatus('Opening…', false, 'gate-status');
  try {
    const page = await getJson(`${api}/photos`);
    $('password').value = '';
    $('gate').hidden = true;
    $('library').hidden = false;
    showLibrary(page);
    $('query').focus();
  } catch (error) {
    password = '';
    setStatus(error.message, true, 'gate-status');
  }
}

$('signin').addEventListener('submit', (event) => {
  event.preventDefault();
  password = $('password').value;
  api = '/api';
  enter();
});

$('try-demo').addEventListener('click', () => {
  api = '/api/demo';
  $('demo-bar').hidden = false;
  $('add').hidden = $('delete').hidden = true;
  $('signout').textContent = 'Leave demo';
  enter();
});

$('demo-bar').addEventListener('click', ({ target }) => {
  if (target.tagName !== 'BUTTON') return;
  $('query').value = target.textContent;
  $('search').requestSubmit();
});

$('signout').addEventListener('click', () => location.reload());

/* Grid */

async function imageUrl(id, size) {
  const response = await request(`${api}/photos/${id}/${size}`);
  return URL.createObjectURL(await response.blob());
}

function tile(photo) {
  const item = document.createElement('li');
  const button = document.createElement('button');
  const image = document.createElement('img');
  button.type = 'button';
  button.className = 'tile';
  button.dataset.id = photo.id;
  image.alt = photo.name;
  button.append(image);
  item.append(button);
  loadThumb(photo, image, item);
  return item;
}

async function loadThumb(photo, image, item) {
  const current = view;
  try {
    const url = photo.preview ? URL.createObjectURL(photo.preview) : await imageUrl(photo.id, 'thumb');
    if (current !== view) return URL.revokeObjectURL(url);
    urls.push(url);
    image.src = url;
  } catch {
    // A deleted photo can stay in search results for a few seconds.
    item.remove();
  }
}

function clearGrid() {
  view += 1;
  urls.forEach(URL.revokeObjectURL);
  urls = [];
  photos = new Map();
  $('grid').replaceChildren();
}

function addToGrid(list, atStart = false) {
  const fresh = list.filter((photo) => !photos.has(photo.id));
  fresh.forEach((photo) => photos.set(photo.id, photo));
  $('grid')[atStart ? 'prepend' : 'append'](...fresh.map(tile));
}

function showLibrary(page) {
  clearGrid();
  $('title').textContent = 'All photos';
  $('show-all').hidden = true;
  $('query').value = '';
  addPage(page);
}

function addPage(page) {
  cursor = page.cursor;
  addToGrid(page.photos);
  $('more').hidden = !cursor;
  $('empty').hidden = photos.size > 0;
}

async function openLibrary() {
  try {
    showLibrary(await getJson(`${api}/photos`));
    setStatus('');
  } catch (error) {
    setStatus(error.message, true);
  }
}

$('show-all').addEventListener('click', openLibrary);

$('more').addEventListener('click', async () => {
  const current = view;
  $('more').disabled = true;
  try {
    const page = await getJson(`${api}/photos?cursor=${encodeURIComponent(cursor)}`);
    if (current === view) addPage(page);
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    $('more').disabled = false;
  }
});

/* Search */

$('search').addEventListener('submit', async (event) => {
  event.preventDefault();
  const query = $('query').value.trim();
  if (!query) return openLibrary();
  const current = ++view;
  setStatus('Searching…');
  try {
    const { photos: found } = await getJson(`${api}/search`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, limit: api === '/api' ? 24 : 6 }),
    });
    if (current !== view) return;
    clearGrid();
    $('title').textContent = `“${query}”`;
    $('show-all').hidden = false;
    $('more').hidden = $('empty').hidden = true;
    addToGrid(found);
    setStatus(found.length ? 'Closest matches first.' : 'Nothing found. New photos can take a minute to become searchable.');
  } catch (error) {
    if (current === view) setStatus(error.message, true);
  }
});

/* Upload */

/** Redraw the photo at a smaller size. This also removes location data stored in the file. */
async function resize(bitmap, edge, quality) {
  const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
  if (!blob) throw new Error('The image could not be converted.');
  return blob;
}

async function uploadOne(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('not an image this browser can open');
  }
  const [photo, preview] = [await resize(bitmap, PHOTO_EDGE, 0.86), await resize(bitmap, PREVIEW_EDGE, 0.8)];
  bitmap.close();
  const form = new FormData();
  form.append('photo', photo, 'photo.jpg');
  form.append('preview', preview, 'preview.jpg');
  form.append('name', file.name);
  return { ...(await getJson(`${api}/photos`, { method: 'POST', body: form })), preview };
}

async function upload(files) {
  if (uploading || !files.length) return;
  uploading = true;
  $('add').disabled = $('add-first').disabled = true;
  if (!$('show-all').hidden) await openLibrary();
  const problems = [];
  let done = 0;
  for (const [index, file] of files.entries()) {
    setStatus(`Adding ${index + 1} of ${files.length}: ${file.name}`);
    try {
      const photo = await uploadOne(file);
      done += 1;
      if ($('show-all').hidden) {
        $('empty').hidden = true;
        addToGrid([photo], true);
      }
    } catch (error) {
      problems.push(`${file.name}: ${error.message}`);
    }
  }
  const added = done ? `${done} ${done === 1 ? 'photo' : 'photos'} added. Search can find ${done === 1 ? 'it' : 'them'} in about a minute.` : '';
  setStatus([added, ...problems.slice(0, 3), problems.length > 3 ? `${problems.length - 3} more failed.` : '']
    .filter(Boolean).join(' '), problems.length > 0);
  uploading = false;
  $('add').disabled = $('add-first').disabled = false;
}

for (const id of ['add', 'add-first']) $(id).addEventListener('click', () => $('files').click());
$('files').addEventListener('change', () => {
  const files = [...$('files').files];
  $('files').value = '';
  upload(files);
});

const hasFiles = (event) => password && event.dataTransfer?.types.includes('Files');
document.addEventListener('dragover', (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  document.body.classList.add('dropping');
});
document.addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) document.body.classList.remove('dropping');
});
document.addEventListener('drop', (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  document.body.classList.remove('dropping');
  upload([...event.dataTransfer.files]);
});

/* Viewer */

$('grid').addEventListener('click', async (event) => {
  const button = event.target.closest('.tile');
  if (!button) return;
  const photo = opened = photos.get(button.dataset.id);
  $('viewer-name').textContent = photo.name;
  $('viewer-date').textContent = photo.uploadedAt ? `Added ${new Date(photo.uploadedAt).toLocaleDateString()}` : '';
  $('viewer-image').alt = photo.name;
  $('viewer-image').src = button.querySelector('img').src;
  $('viewer').showModal();
  try {
    const url = await imageUrl(photo.id, 'photo');
    if (opened !== photo) return URL.revokeObjectURL(url);
    urls.push(url);
    $('viewer-image').src = url;
  } catch { /* The preview stays visible. */ }
});

$('close').addEventListener('click', () => $('viewer').close());
$('viewer').addEventListener('click', (event) => event.target === $('viewer') && $('viewer').close());
$('viewer').addEventListener('close', () => {
  opened = null;
  $('viewer-image').removeAttribute('src');
});

$('delete').addEventListener('click', async () => {
  const photo = opened;
  if (!photo || !confirm(`Delete “${photo.name}”? This cannot be undone.`)) return;
  $('delete').disabled = true;
  try {
    await request(`${api}/photos/${photo.id}`, { method: 'DELETE' });
    photos.delete(photo.id);
    document.querySelector(`[data-id="${photo.id}"]`)?.closest('li').remove();
    $('empty').hidden = photos.size > 0 || !$('show-all').hidden;
    setStatus('Photo deleted.');
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    $('delete').disabled = false;
    $('viewer').close();
  }
});
