// Просмотр 3D-моделей: IFC, RVT, SKP, STEP, glTF/GLB, OBJ, DAE. Всё считается в браузере.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { ColladaLoader } from 'three/examples/jsm/loaders/ColladaLoader.js';
import { approximateRvtOpenings, isEmptyRvtPanel, outlineRvtSlab } from './rvt-geometry.js';
import { ifcPlacement } from './ifc-coordinates.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const BASE = new URL('./', import.meta.url).href;

// ---------- сцена ----------
const host = $('#view');
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
host.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xeef1f4);
const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 1e6);
camera.position.set(10, 8, 10);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.screenSpacePanning = true;
scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(1, 2, 1.4);
scene.add(sun);
const grid = new THREE.GridHelper(1, 20, 0xb9c2cc, 0xd6dce2);
grid.visible = false;
scene.add(grid);
const root = new THREE.Group();
scene.add(root);
const hlGroup = new THREE.Group();
scene.add(hlGroup);
const measureGroup = new THREE.Group();
scene.add(measureGroup);

function resize() {
  const w = host.clientWidth, h = host.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / Math.max(h, 1);
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(host);
resize();
renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });

// ---------- состояние ----------
let model = null; // { kind, name, units, ifc?: {api, id, buckets, ranges}, objects? }
const models = [];
let viewOrigin = null;
let selected = null;
const bbox = new THREE.Box3();
const hiddenObjects = new Set(), hiddenIfc = new Set();
const visibilityCategories = new WeakMap();

function status(t, kind = '') { const s = $('#status'); s.textContent = t || ''; s.title = t || ''; s.className = kind; }
function busy(on, text = '') { $('#busy').hidden = !on; $('#busyText').textContent = text; }

function clearModel() {
  closeVisibilityMenu();
  hiddenObjects.clear(); hiddenIfc.clear(); showAllButton.disabled = true;
  clearSelection(); clearMeasure();
  const dispose = (o) => { if (o.geometry) o.geometry.dispose(); const m = o.material; (Array.isArray(m) ? m : m ? [m] : []).forEach((x) => { x.map?.dispose(); x.dispose(); }); };
  root.traverse(dispose);
  for (const entry of models) {
    for (const o of entry.rvtDiscarded || []) o.traverse(dispose);
    for (const material of entry.rvtOutlineMaterials || []) material.dispose();
    if (entry.ifc) { try { entry.ifc.api.CloseModel(entry.ifc.id); } catch {} }
  }
  $('#rvtOptions').hidden = true;
  $('#rvtOffsets').hidden = true;
  root.clear();
  models.length = 0;
  viewOrigin = null;
  model = null;
  $('#tree').innerHTML = ''; $('#props').innerHTML = '<p class="hint">Выберите элемент на модели или в дереве.</p>';
  $('#info').textContent = '';
  grid.visible = false;
  bbox.makeEmpty();
}

// ---------- камера ----------
function fit(dir = new THREE.Vector3(1, 0.8, 1)) {
  bbox.setFromObject(root);
  if (bbox.isEmpty()) return;
  const c = bbox.getCenter(new THREE.Vector3());
  const r = bbox.getSize(new THREE.Vector3()).length() / 2 || 1;
  // на узком (портретном) экране вписываем по горизонтали
  const vh = THREE.MathUtils.degToRad(camera.fov / 2), hh = Math.atan(Math.tan(vh) * camera.aspect);
  const d = r / Math.sin(Math.min(vh, hh)) * 1.05;
  camera.near = Math.max(r / 1000, 0.01); camera.far = r * 100; camera.updateProjectionMatrix();
  camera.position.copy(c).add(dir.clone().normalize().multiplyScalar(d));
  controls.target.copy(c); controls.update();
  grid.scale.setScalar(r * 4); grid.position.set(c.x, bbox.min.y, c.z); grid.visible = true;
}
document.querySelectorAll('[data-viewdir]').forEach((b) => b.onclick = () => {
  const v = { iso: [1, 0.8, 1], top: [0, 1, 0.0001], front: [0, 0, 1], side: [1, 0, 0] }[b.dataset.viewdir];
  fit(new THREE.Vector3(...v));
});

// ---------- сечение ----------
const clip = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);
let clipAxis = 'off', clipFlip = false;
function applyClip() {
  if (clipAxis === 'off' || bbox.isEmpty()) { renderer.clippingPlanes = []; $('#clipPos').disabled = true; return; }
  $('#clipPos').disabled = false;
  const i = { x: 0, y: 1, z: 2 }[clipAxis];
  const lo = bbox.min.getComponent(i), hi = bbox.max.getComponent(i);
  const t = +$('#clipPos').value / 1000;
  const pos = lo + (hi - lo) * t;
  const n = new THREE.Vector3(); n.setComponent(i, clipFlip ? 1 : -1);
  clip.normal.copy(n); clip.constant = clipFlip ? -pos : pos;
  renderer.clippingPlanes = [clip];
}
$('#clipAxis').onchange = (e) => { clipAxis = e.target.value; applyClip(); };
$('#clipPos').oninput = applyClip;
$('#clipFlip').onclick = () => { clipFlip = !clipFlip; applyClip(); };

// ---------- выбор ----------
const ray = new THREE.Raycaster();
ray.params.Line.threshold = 0.075;
const ptr = new THREE.Vector2();
let downAt = null;
let rightDown = null, rightDragged = false;
renderer.domElement.addEventListener('pointerdown', (e) => {
  if (e.button === 0) downAt = [e.clientX, e.clientY];
  if (e.button === 2) { rightDown = [e.clientX, e.clientY]; rightDragged = false; }
});
renderer.domElement.addEventListener('pointermove', (e) => {
  if ((e.buttons & 2) && rightDown && Math.hypot(e.clientX - rightDown[0], e.clientY - rightDown[1]) > 4) rightDragged = true;
});
renderer.domElement.addEventListener('pointerup', (e) => {
  if (e.button === 2) {
    const clicked = rightDown && !rightDragged && Math.hypot(e.clientX - rightDown[0], e.clientY - rightDown[1]) <= 4;
    rightDown = null;
    if (!clicked || !model) return;
    const hit = pick(e);
    if (!hit) return;
    const target = hit.object.userData.ifc ? ifcElementFromHit(hit) : elementObject(hit.object);
    if (target != null) openVisibilityMenu(e, target);
    return;
  }
  if (e.button !== 0 || !downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) return;
  const hit = pick(e); if (measuring) { measureClick(hit); return; }
  if (!hit) { clearSelection(); return; }
  if (hit.object.userData.ifc) selectIfc(ifcElementFromHit(hit)); else selectObject(hit.object);
});
function pick(e) {
  const r = renderer.domElement.getBoundingClientRect();
  ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ptr, camera);
  for (const hit of ray.intersectObjects(root.children, true)) {
    if (!objectIsVisible(hit.object) || (clipAxis !== 'off' && clip.distanceToPoint(hit.point) < -1e-6)) continue;
    if (hit.object.isMesh && !hit.object.userData.outlineOnly) return hit;
    if (hit.object.isLineSegments && hit.object.parent?.userData.outlineOnly) return { ...hit, object: hit.object.parent };
  }
  return null;
}
const hlMat = new THREE.MeshBasicMaterial({ color: 0xff7a1a, transparent: true, opacity: 0.55, depthTest: true, polygonOffset: true, polygonOffsetFactor: -2, side: THREE.DoubleSide });
function clearSelection() {
  hlGroup.children.forEach((m) => m.geometry.dispose()); hlGroup.clear();
  if (selected?.obj) {
    const material = selected.obj.material;
    (Array.isArray(material) ? material : [material]).forEach((m) => m.dispose());
    selected.obj.material = selected.orig;
  }
  if (selected?.outline) selected.outline.material.color.copy(selected.outlineColor);
  selected = null;
  document.querySelectorAll('#tree .on').forEach((x) => x.classList.remove('on'));
}

// ---------- видимость элементов ----------
const visibilityMenu = $('#visibilityMenu');
const visibilityAction = $('#visibilityAction');
const categoryAction = $('#visibilityCategory');
const showAllButton = $('#btnShowAll');
function closeVisibilityMenu() { visibilityMenu.hidden = true; visibilityAction.onclick = null; categoryAction.onclick = null; }

function elementObject(object) {
  if (object.userData.rvt) {
    for (let node = object; node && node !== root; node = node.parent) {
      if (node.userData.entityIndex !== undefined) return node;
    }
  }
  return object;
}

function objectIsVisible(object) {
  for (let node = object; node !== root; node = node.parent) if (!node.visible) return false;
  return true;
}

function markHiddenRows() {
  for (const row of $('#tree').querySelectorAll('[data-uuid], [data-eid]')) {
    row.classList.toggle('is-hidden', isHidden(row.visibilityObject));
  }
  showAllButton.disabled = !hiddenObjects.size && !hiddenIfc.size;
}

function isHidden(target) { return target?.ifc ? hiddenIfc.has(target) : hiddenObjects.has(target); }

function categoryTargets(target) {
  const { ifc } = target;
  let group = target;
  if (!ifc) {
    while (group.parent && group.parent !== root) group = group.parent;
    if (group.userData.kind !== 'rvt') return [];
  }
  const key = ifc || group;
  const categoryOf = (item) => ifc ? ifc.api.GetLineType(ifc.id, item.eid) : item.userData.ifcType || item.userData.rvt?.type;
  let categories = visibilityCategories.get(key);
  if (!categories) {
    categories = new Map();
    const add = (item) => {
      const category = categoryOf(item);
      if (!category) return;
      if (!categories.has(category)) categories.set(category, new Set());
      categories.get(category).add(item);
    };
    if (ifc) for (const eid of ifc.byId.keys()) add(ifc.elements.get(eid));
    else group.traverse((object) => { if (object.isMesh) add(elementObject(object)); });
    visibilityCategories.set(key, categories);
  }
  return [...(categories.get(categoryOf(target)) || [])];
}

function setHidden(targets, hidden) {
  const changedBuckets = new Set();
  const active = selected?.obj ? elementObject(selected.obj) : selected?.target;
  for (const target of targets) {
    if (isHidden(target) === hidden) continue;
    if (target.ifc) {
      if (hidden) hiddenIfc.add(target); else hiddenIfc.delete(target);
      for (const [mesh] of target.ifc.byId.get(target.eid)) changedBuckets.add(mesh);
    } else {
      if (hidden) hiddenObjects.add(target); else hiddenObjects.delete(target);
      target.visible = !hidden;
    }
  }
  updateIfcVisibility(changedBuckets);
  if (hidden && isHidden(active)) {
    clearSelection();
    $('#props').innerHTML = '<p class="hint">Выберите элемент на модели или в дереве.</p>';
  }
  markHiddenRows();
}

function openVisibilityMenu(event, target) {
  const hidden = isHidden(target);
  visibilityAction.textContent = hidden ? 'Показать элемент' : 'Скрыть элемент';
  visibilityAction.onclick = () => { closeVisibilityMenu(); setHidden([target], !hidden); };
  const category = categoryTargets(target);
  categoryAction.hidden = !category.length;
  const categoryHidden = category.every(isHidden);
  categoryAction.textContent = categoryHidden ? 'Показать категорию' : 'Скрыть категорию';
  categoryAction.onclick = () => { closeVisibilityMenu(); setHidden(category, !categoryHidden); };
  visibilityMenu.hidden = false;
  visibilityMenu.style.left = `${Math.max(0, Math.min(event.clientX, innerWidth - visibilityMenu.offsetWidth))}px`;
  visibilityMenu.style.top = `${Math.max(0, Math.min(event.clientY, innerHeight - visibilityMenu.offsetHeight))}px`;
  visibilityAction.focus({ preventScroll: true });
}

renderer.domElement.addEventListener('contextmenu', (event) => event.preventDefault());
$('#tree').addEventListener('contextmenu', (event) => {
  const row = event.target.closest('li[data-uuid], li[data-eid]');
  if (!row) return;
  const target = row.visibilityObject;
  if (!target) return;
  event.preventDefault(); closeVisibilityMenu(); openVisibilityMenu(event, target);
});
document.addEventListener('pointerdown', (event) => { if (!visibilityMenu.contains(event.target)) closeVisibilityMenu(); });
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeVisibilityMenu(); });
showAllButton.onclick = () => {
  for (const object of hiddenObjects) object.visible = true;
  hiddenObjects.clear();
  if (hiddenIfc.size) {
    const changedBuckets = new Set();
    for (const { ifc, eid } of hiddenIfc) for (const [mesh] of ifc.byId.get(eid)) changedBuckets.add(mesh);
    hiddenIfc.clear();
    updateIfcVisibility(changedBuckets);
  }
  markHiddenRows();
};

function bindObjectRow(row, object) {
  row.dataset.uuid = object.uuid;
  row.visibilityObject = elementObject(object);
  row.classList.toggle('is-hidden', hiddenObjects.has(row.visibilityObject));
}

function bindIfcRow(row, ifc, eid) {
  row.dataset.eid = eid;
  row.dataset.ifc = ifc.id;
  row.visibilityObject = ifc.byId.has(eid) ? ifc.elements.get(eid) : null;
  row.classList.toggle('is-hidden', isHidden(row.visibilityObject));
}

// ---------- замер ----------
let measuring = false, mPts = [];
$('#btnMeasure').onclick = () => { measuring = !measuring; $('#btnMeasure').classList.toggle('on', measuring); mPts = []; status(measuring ? 'Замер: щёлкните две точки на модели' : ''); };
function clearMeasure() { measureGroup.children.forEach((o) => o.geometry?.dispose()); measureGroup.clear(); $('#measure').hidden = true; mPts = []; }
function measureClick(hit) {
  if (!hit) return;
  if (mPts.length === 2) clearMeasure();
  mPts.push(hit.point.clone());
  const r = bbox.getSize(new THREE.Vector3()).length() / 300 || 0.05;
  const dot = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 8), new THREE.MeshBasicMaterial({ color: 0xd64545, depthTest: false }));
  dot.position.copy(hit.point); dot.renderOrder = 10; measureGroup.add(dot);
  if (mPts.length === 2) {
    const g = new THREE.BufferGeometry().setFromPoints(mPts);
    const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0xd64545, depthTest: false })); l.renderOrder = 10; measureGroup.add(l);
    const d = mPts[0].distanceTo(mPts[1]);
    const u = model?.units;
    $('#measure').hidden = false;
    $('#measure').textContent = u === 'м' ? `Расстояние: ${d >= 1 ? d.toFixed(3) + ' м' : (d * 1000).toFixed(0) + ' мм'}` : `Расстояние: ${d.toFixed(3)} (единицы файла)`;
  }
}

// ---------- открытие файлов ----------
const LABEL = { ifc: 'IFC', rvt: 'RVT', skp: 'SketchUp (SKP)', stp: 'STEP', step: 'STEP', glb: 'glTF (GLB)', gltf: 'glTF', obj: 'OBJ', dae: 'Collada (DAE)' };
const ext = (n) => (n.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
const canCombine = (kind) => kind === 'ifc' || kind === 'rvt';
let addToView = false;
$('#btnOpen').onclick = () => { addToView = false; $('#file').click(); };
$('#btnAdd').onclick = () => { addToView = true; $('#file').click(); };
$('#file').onchange = (e) => { if (e.target.files.length) openFiles([...e.target.files], addToView); e.target.value = ''; addToView = false; };
['dragenter', 'dragover'].forEach((t) => host.addEventListener(t, (e) => { e.preventDefault(); host.classList.add('drop'); }));
['dragleave', 'drop'].forEach((t) => host.addEventListener(t, (e) => { e.preventDefault(); host.classList.remove('drop'); }));
host.addEventListener('drop', (e) => { const f = [...e.dataTransfer.files]; if (f.length) openFiles(f); });

async function openFiles(files, append = false) {
  const openButton = $('#btnOpen');
  const addButton = $('#btnAdd');
  if (openButton.disabled) return;
  const mains = files.filter((f) => LABEL[ext(f.name)]);
  if (!mains.length) { status('Этот формат не поддерживается. Откройте IFC, RVT, SKP, STEP (.stp, .step), GLB/glTF, OBJ или DAE.', 'err'); return; }
  if ((mains.length > 1 || (append && models.length)) && (mains.some((f) => !canCombine(ext(f.name))) || (append && models.some((entry) => !canCombine(entry.kind))))) {
    status('В одной сборке можно открыть несколько файлов IFC и RVT.', 'err'); return;
  }
  if ((mains.length > 1 || (append && models.length)) && mains.some((file) => ext(file.name) === 'rvt')) {
    const dialog = $('#rvtPlacement');
    if (dialog.open) return;
    const confirmed = await new Promise((resolve) => {
      dialog.returnValue = '';
      dialog.addEventListener('close', () => resolve(dialog.returnValue === 'internal'), { once: true });
      dialog.showModal();
    });
    if (!confirmed) return;
  }
  openButton.disabled = true; addButton.disabled = true;
  if (!append) clearModel();
  $('#welcome').hidden = true;
  closeVisibilityMenu(); clearSelection(); clearMeasure(); status('');
  const t0 = performance.now();
  const errors = [];
  try {
    for (const main of mains) {
      const kind = ext(main.name);
      busy(true, `Открываю ${main.name}…`);
      try {
        if (kind === 'ifc') await loadIfc(main);
        else if (kind === 'rvt') { checkCoordinates(''); await loadRvt(main); }
        else if (kind === 'skp') await loadSkp(main);
        else if (kind === 'stp' || kind === 'step') await loadStep(main);
        else await loadGeneric(main, files, kind);
        models.push(model);
        model.size = main.size;
      } catch (error) {
        console.error(error);
        errors.push(`${main.name} — ${errorText(kind, error)}`);
      }
    }
    if (!models.length) { clearModel(); $('#welcome').hidden = false; status(errors.join(' · '), 'err'); return; }
    model = models.at(-1);
    $('#rvtOffsets').hidden = models.length < 2 || !models.some((entry) => entry.kind === 'rvt');
    fit(); applyClip();
    if (models.length > 1) {
      $('#info').textContent = `Сборка · файлов: ${models.length} · ${dims()}`;
      document.title = 'Сборка моделей — Просмотр 3D-моделей';
    } else {
      const n = model.ifc ? model.ifc.count : countMeshes();
      const format = model.revitVersion ? `RVT · Revit ${model.revitVersion}` : LABEL[model.kind];
      $('#info').textContent = `${format} · ${(model.size / 1048576).toFixed(1)} МБ · ${model.ifc ? 'элементов' : 'объектов'}: ${n} · ${dims()}`;
      document.title = `${model.name} — Просмотр 3D-моделей`;
    }
    const rvt = models.some((entry) => entry.kind === 'rvt');
    const message = rvt && models.length > 1 ? 'RVT размещены по внутренним началам координат' : rvt ? 'RVT · геометрия может быть неполной' : model.crs || `Открыто за ${((performance.now() - t0) / 1000).toFixed(1)} с`;
    status(errors.length ? errors.join(' · ') : message, errors.length ? 'err' : '');
  } finally {
    busy(false); openButton.disabled = false; addButton.disabled = !models.length || !models.every((entry) => canCombine(entry.kind));
  }
}

function checkCoordinates(crs) {
  if (models.length && (models[0].crs || '') !== crs) {
    throw new Error('В сборке используются разные системы координат. Откройте IFC, экспортированные в одной системе.');
  }
}
function errorText(kind, err) {
  const m = String(err?.message || err);
  if (/memory|allocation|Array buffer/i.test(m)) return 'Не хватило памяти браузера: модель слишком большая для просмотра онлайн.';
  if (kind === 'rvt') return 'Не удалось построить 3D-модель из RVT. Попробуйте открыть экспорт этой модели в IFC. (' + m + ')';
  if (kind === 'skp') return 'Не удалось прочитать SKP. Попробуйте пересохранить файл в SketchUp или экспортировать в DAE/GLB. (' + m + ')';
  return 'Не удалось открыть файл: ' + m;
}
function countMeshes() { let n = 0; root.traverse((o) => { if (o.isMesh) n++; }); return n; }
function dims() {
  const s = bbox.getSize(new THREE.Vector3());
  const u = model.units === 'м' ? ' м' : '';
  return `габариты ${s.x.toFixed(1)} × ${s.z.toFixed(1)} × ${s.y.toFixed(1)}${u}`;
}

// ---------- glTF / OBJ / DAE ----------
function blobManager(files) {
  const urls = new Map(files.map((f) => [f.name.toLowerCase(), URL.createObjectURL(f)]));
  const mgr = new THREE.LoadingManager();
  mgr.setURLModifier((u) => { const n = decodeURIComponent(u.split(/[\\/]/).pop()).toLowerCase(); return urls.get(n) || u; });
  return { mgr, urls, done: () => urls.forEach((u) => URL.revokeObjectURL(u)) };
}
async function loadGeneric(main, files, kind) {
  const { mgr, urls, done } = blobManager(files);
  const url = urls.get(main.name.toLowerCase());
  let obj;
  try {
    if (kind === 'glb' || kind === 'gltf') obj = (await new GLTFLoader(mgr).loadAsync(url)).scene;
    else if (kind === 'dae') obj = (await new ColladaLoader(mgr).loadAsync(url)).scene;
    else {
      const loader = new OBJLoader(mgr);
      const mtl = files.find((f) => ext(f.name) === 'mtl');
      if (mtl) { const m = await new MTLLoader(mgr).loadAsync(urls.get(mtl.name.toLowerCase())); m.preload(); loader.setMaterials(m); }
      obj = await loader.loadAsync(url);
    }
  } finally { setTimeout(done, 5000); }
  model = { kind, name: main.name, units: kind === 'glb' || kind === 'gltf' ? 'м' : '' };
  prepObject(obj); root.add(obj); buildObjectTree(obj);
}
async function loadSkp(file) {
  const buf = await file.arrayBuffer();
  const res = await new Promise((resolve, reject) => {
    const w = new Worker(new URL('skp-worker.js?v=3', BASE), { type: 'module' });
    w.onmessage = (e) => {
      const d = e.data;
      if (d.type === 'progress' && d.p?.total) busy(true, `Разбираю SKP… ${Math.round((d.p.current / d.p.total) * 100)}%`);
      if (d.type === 'done') { w.terminate(); resolve(d); }
      if (d.type === 'error') { w.terminate(); reject(new Error(d.message)); }
    };
    w.onerror = (e) => { w.terminate(); reject(new Error(e.message || 'ошибка потока')); };
    w.postMessage({ buf }, [buf]);
  });
  busy(true, 'Строю модель…');
  const gltf = await new GLTFLoader().parseAsync(res.glb, '');
  model = { kind: 'skp', name: file.name, units: 'м' };
  prepObject(gltf.scene); root.add(gltf.scene);
  const meshes = []; gltf.scene.traverse((o) => { if (o.isMesh) meshes.push(o); });
  if (res.meta && meshes.length === res.meta.length) {
    meshes.forEach((o, i) => { const mt = res.meta[i]; o.userData.skp = mt; o.name = mt.name && mt.name !== 'ROOT' ? mt.name : (mt.def && mt.def !== 'ROOT_MODEL' ? mt.def : 'Геометрия модели'); });
    buildSkpTree(meshes);
  } else buildObjectTree(gltf.scene);
}

async function loadRvt(file) {
  const buffer = await file.arrayBuffer();
  const { glb, version, elements } = await new Promise((resolve, reject) => {
    const worker = new Worker(new URL('rvt-worker.js?v=2', BASE), { type: 'module' });
    const fail = (message) => { worker.terminate(); reject(new Error(message)); };
    worker.onmessage = ({ data }) => {
      if (data.progress) { busy(true, data.progress); return; }
      if (data.error) { fail(data.error); return; }
      worker.terminate();
      resolve(data);
    };
    worker.onerror = (event) => fail(event.message || 'Ошибка модуля RVT.');
    worker.onmessageerror = () => fail('Не удалось получить геометрию RVT.');
    worker.postMessage(buffer, [buffer]);
  });

  const { scene } = await new GLTFLoader().parseAsync(glb, '');
  const discarded = new Set(), outlineMaterials = new Set();
  scene.traverse((object) => {
    if (!object.isMesh) return;
    let node = object;
    while (node && node.userData.entityIndex === undefined) node = node.parent;
    if (node) {
      const element = elements.get(node.userData.entityIndex);
      if (element) {
        if (isEmptyRvtPanel(element)) { discarded.add(node); return; }
        object.name = element.name || object.name;
        object.userData.rvt = element;
        if (element.boundsOnly) {
          const material = outlineRvtSlab(object);
          if (material) outlineMaterials.add(material);
        }
      }
    }
  });
  for (const object of discarded) object.removeFromParent();
  let meshCount = 0;
  scene.traverse((object) => { if (object.isMesh) meshCount++; });
  if (!meshCount) throw new Error('В файле не удалось прочитать геометрию элементов.');
  busy(true, 'Проверяю оконные проёмы…');
  prepObject(scene);
  const openings = await approximateRvtOpenings(scene);
  const replacedGeometries = new Set();
  for (const { mesh, geometry, original } of openings.changes) {
    replacedGeometries.add(original);
    mesh.geometry = geometry;
  }
  scene.traverse((object) => replacedGeometries.delete(object.geometry));
  for (const geometry of replacedGeometries) geometry.dispose();
  model = { kind: 'rvt', name: file.name, units: 'м', revitVersion: version, rvtDiscarded: discarded, rvtOutlineMaterials: outlineMaterials };
  if (openings.changes.length) $('#rvtOptions').hidden = false;
  scene.name = file.name;
  scene.userData.kind = 'rvt';
  if (!viewOrigin) viewOrigin = new THREE.Vector3();
  scene.position.sub(viewOrigin);
  model.placement = { scene, origin: scene.position.clone(), offsets: [0, 0, 0, 0] };
  root.add(scene); buildObjectTree(scene);
}

const offsetDialog = $('#rvtOffsetDialog');
const offsetModel = $('#rvtOffsetModel');
const offsetFields = [...offsetDialog.querySelectorAll('input[type="number"]')];
function showOffsets() {
  const entry = models[Number(offsetModel.value)];
  entry.placement.offsets.forEach((value, i) => { offsetFields[i].value = value; });
}
$('#rvtOffsets').onclick = () => {
  offsetModel.replaceChildren();
  models.forEach((entry, i) => { if (entry.placement) offsetModel.add(new Option(entry.name, i)); });
  showOffsets();
  offsetDialog.showModal();
};
offsetModel.onchange = showOffsets;
$('#rvtOffsetForm').onsubmit = (event) => {
  if (event.submitter?.value !== 'apply') return;
  const { placement } = models[Number(offsetModel.value)];
  const [x, y, z, angle] = offsetFields.map((field) => field.valueAsNumber);
  if (![x, y, z, angle].every(Number.isFinite)) { event.preventDefault(); return; }
  placement.offsets = [x, y, z, angle];
  // Координаты Revit X/Y/Z преобразуются в координаты сцены X/−Z/Y.
  placement.scene.position.copy(placement.origin).add(new THREE.Vector3(x, z, -y));
  placement.scene.rotation.y = THREE.MathUtils.degToRad(angle);
  clearSelection(); clearMeasure(); fit(); applyClip();
  $('#info').textContent = `Сборка · файлов: ${models.length} · ${dims()}`;
  status('К RVT применено ручное размещение');
};

async function loadStep(file) {
  busy(true, 'Разбираю STEP… Для большой сборки это может занять около минуты.');
  const buffer = await file.arrayBuffer();
  const result = await new Promise((resolve, reject) => {
    const worker = new Worker(new URL('step-worker.js?v=1', BASE));
    const fail = (message) => { worker.terminate(); reject(new Error(message)); };
    worker.onmessage = ({ data }) => {
      worker.terminate();
      if (data.error) reject(new Error(data.error));
      else resolve(data);
    };
    worker.onerror = (event) => fail(event.message || 'Ошибка модуля STEP.');
    worker.onmessageerror = () => fail('Не удалось получить геометрию STEP.');
    worker.postMessage(buffer, [buffer]);
  });

  const assembly = new THREE.Group();
  assembly.name = file.name;
  // CAD-координаты Z вверх → Three.js Y вверх.
  assembly.rotation.x = -Math.PI / 2;
  root.add(assembly);
  const addNode = (parent, node) => {
    for (const index of node.meshes) {
      const part = result.meshes[index];
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(part.position, 3));
      geometry.setIndex(new THREE.BufferAttribute(part.index, 1));
      if (part.normal) geometry.setAttribute('normal', new THREE.BufferAttribute(part.normal, 3));
      if (part.colors) geometry.setAttribute('color', new THREE.BufferAttribute(part.colors, 3));
      const color = part.colors ? 0xffffff : part.color ? new THREE.Color(...part.color) : 0xa4b4c5;
      const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, vertexColors: !!part.colors }));
      mesh.name = part.name || node.name || 'Деталь ' + (index + 1);
      parent.add(mesh);
    }
    for (const child of node.children) {
      const group = new THREE.Group();
      group.name = child.name || 'Сборка';
      parent.add(group);
      addNode(group, child);
    }
  };
  addNode(assembly, result.root);
  prepObject(assembly);
  model = { kind: 'step', name: file.name, units: 'м' };
  buildObjectTree(assembly);
}

function prepObject(obj) {
  obj.traverse((o) => {
    if (!o.isMesh) return;
    const ms = Array.isArray(o.material) ? o.material : [o.material];
    ms.forEach((m) => { m.side = THREE.DoubleSide; });
    if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();
  });
}
function selectObject(o) {
  clearSelection();
  if (!o) return;
  selected = { obj: o, orig: o.material };
  if (o.userData.outlineOnly) {
    selected.outline = o.children.find((child) => child.isLineSegments);
    selected.outlineColor = selected.outline.material.color.clone();
    selected.outline.material.color.set(0xff7a1a);
  }
  const hl = (m) => { const c = m.clone(); if (c.emissive) { c.emissive.set(0xff7a1a); c.emissiveIntensity = 0.55; } else if (c.color) c.color.lerp(new THREE.Color(0xff7a1a), 0.6); return c; };
  o.material = Array.isArray(o.material) ? o.material.map(hl) : hl(o.material);
  const li = document.querySelector(`#tree [data-uuid="${o.uuid}"]`); if (li) { li.classList.add('on'); li.scrollIntoView({ block: 'nearest' }); }
  const b = new THREE.Box3().setFromObject(o), s = b.getSize(new THREE.Vector3());
  const ms = (Array.isArray(selected.orig) ? selected.orig : [selected.orig]).map((m) => m.name).filter(Boolean);
  const tri = o.geometry.index ? o.geometry.index.count / 3 : o.geometry.attributes.position.count / 3;
  const u = model.units === 'м' ? ' м' : '';
  const rvt = o.userData.rvt;
  if (rvt) {
    const rows = [['Имя', o.name], ['Тип IFC', rvt.type], ['Уровень', rvt.level || '—'], ['Габариты', `${s.x.toFixed(2)} × ${s.z.toFixed(2)} × ${s.y.toFixed(2)} м`]];
    if (o.userData.outlineOnly) rows.push(['Геометрия', 'Габаритный контур. Форма плиты не восстановлена.']);
    props([['Элемент Revit', rows]]); return;
  }
  const sk = o.userData.skp;
  if (sk) {
    const rows = [['Имя', o.name], ['Компонент', sk.def && sk.def !== 'ROOT_MODEL' ? sk.def : '— (геометрия модели)'], ['Тег', sk.layer || '—'], ['Вложенность', sk.path || '—'], ['Габариты', `${s.x.toFixed(2)} × ${s.z.toFixed(2)} × ${s.y.toFixed(2)} м`]];
    const groups = [['Объект SketchUp', rows]];
    const pr = Object.entries(sk.props || {}); if (pr.length) groups.push(['Свойства', pr]);
    Object.entries(sk.attrs || {}).forEach(([k, v]) => { const e = Object.entries(v || {}); if (e.length) groups.push([k, e]); });
    props(groups); return;
  }
  props([['Объект', [['Имя', o.name || '—'], ['Родитель', o.parent?.name || '—'], ['Материал', ms.join(', ') || '—'], ['Треугольников', Math.round(tri)], ['Габариты', `${s.x.toFixed(2)} × ${s.z.toFixed(2)} × ${s.y.toFixed(2)}${u}`]]]]);
}
function buildSkpTree(meshes) {
  // дерево по пути вложенности SketchUp, сверху — теги
  const byLayer = new Map();
  meshes.forEach((o) => { const l = o.userData.skp.layer || 'Без тега'; if (!byLayer.has(l)) byLayer.set(l, []); byLayer.get(l).push(o); });
  const ul = document.createElement('ul');
  for (const [layer, arr] of [...byLayer].sort((a, b) => a[0].localeCompare(b[0]))) {
    const li = document.createElement('li');
    li.innerHTML = `<details open><summary><b>Тег</b> ${esc(layer === 'Layer0' ? 'Layer0 (по умолчанию)' : layer)} <small>${arr.length}</small></summary><ul></ul></details>`;
    const groups = new Map(); arr.forEach((o) => { const k = o.name; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(o); });
    const gu = li.querySelector('ul');
    [...groups].sort((a, b) => a[0].localeCompare(b[0])).forEach(([name, list]) => {
      if (list.length === 1) { const x = document.createElement('li'); x.className = 'leaf'; bindObjectRow(x, list[0]); x.textContent = name; x.onclick = () => selectObject(list[0]); gu.appendChild(x); return; }
      const g = document.createElement('li'); g.innerHTML = `<details><summary>${esc(name)} <small>${list.length}</small></summary><ul></ul></details>`;
      const u2 = g.querySelector('ul'); list.slice(0, 3000).forEach((o, i) => { const x = document.createElement('li'); x.className = 'leaf'; bindObjectRow(x, o); x.textContent = `${name} · ${i + 1}`; x.onclick = () => selectObject(o); u2.appendChild(x); });
      gu.appendChild(g);
    });
    ul.appendChild(li);
  }
  $('#tree').appendChild(ul);
}
function buildObjectTree(obj) {
  const make = (o, depth) => {
    const kids = o.children.filter((c) => c.isMesh || c.children.length);
    if (depth > 0 && !kids.length && !o.isMesh) return null;
    const li = document.createElement('li');
    const name = o.name || (o.isMesh ? 'Объект' : 'Группа');
    if (kids.length) {
      li.innerHTML = `<details${depth < 1 ? ' open' : ''}><summary>${esc(name)} <small>${kids.length}</small></summary><ul></ul></details>`;
      const ul = li.querySelector('ul');
      const add = () => { if (ul.childElementCount) return; kids.slice(0, 2000).forEach((c) => { const x = make(c, depth + 1); if (x) ul.appendChild(x); }); };
      if (depth < 1) add(); else li.querySelector('details').addEventListener('toggle', add, { once: true });
      if (o.isMesh) { bindObjectRow(li, o); li.querySelector('summary').onclick = () => selectObject(o); }
    } else {
      li.textContent = name; li.className = 'leaf'; bindObjectRow(li, o); li.onclick = () => selectObject(o);
    }
    return li;
  };
  const ul = document.createElement('ul'); const top = make(obj, 0); if (top) ul.appendChild(top);
  $('#tree').appendChild(ul);
}

// ---------- IFC ----------
let ifcApi = null;
async function getIfcApi() {
  if (ifcApi) return ifcApi;
  const { IfcAPI } = await import('web-ifc');
  const api = new IfcAPI();
  api.SetWasmPath(BASE, true);
  await api.Init();
  ifcApi = api; return api;
}
async function loadIfc(file) {
  busy(true, 'Загружаю модуль IFC…');
  const api = await getIfcApi();
  busy(true, `Читаю ${file.name}…`);
  const data = new Uint8Array(await file.arrayBuffer());
  const id = api.OpenModel(data, { COORDINATE_TO_ORIGIN: true });
  try {
    await renderIfc(file, api, id);
  } catch (error) {
    api.CloseModel(id);
    throw error;
  }
}
async function renderIfc(file, api, id) {
  busy(true, 'Строю геометрию…');
  await new Promise((r) => setTimeout(r, 30));
  const buckets = new Map(); // цвет → {pos[], nrm[], idx[], ranges:[[id,start,count]]}
  const ids = new Set();
  const m = new THREE.Matrix4(), nm = new THREE.Matrix3(), v = new THREE.Vector3();
  api.StreamAllMeshes(id, (mesh) => {
    const eid = mesh.expressID; ids.add(eid);
    const pgs = mesh.geometries;
    for (let i = 0; i < pgs.size(); i++) {
      const pg = pgs.get(i);
      const g = api.GetGeometry(id, pg.geometryExpressID);
      const vd = api.GetVertexArray(g.GetVertexData(), g.GetVertexDataSize());
      const ix = api.GetIndexArray(g.GetIndexData(), g.GetIndexDataSize());
      g.delete();
      const c = pg.color; const key = `${c.x.toFixed(3)},${c.y.toFixed(3)},${c.z.toFixed(3)},${c.w.toFixed(2)}`;
      let b = buckets.get(key); if (!b) { b = { c, pos: [], nrm: [], idx: [], ranges: [] }; buckets.set(key, b); }
      m.fromArray(pg.flatTransformation); nm.getNormalMatrix(m);
      const base = b.pos.length / 3;
      for (let k = 0; k < vd.length; k += 6) {
        v.set(vd[k], vd[k + 1], vd[k + 2]).applyMatrix4(m); b.pos.push(v.x, v.y, v.z);
        v.set(vd[k + 3], vd[k + 4], vd[k + 5]).applyMatrix3(nm).normalize(); b.nrm.push(v.x, v.y, v.z);
      }
      const start = b.idx.length;
      for (let k = 0; k < ix.length; k++) b.idx.push(ix[k] + base);
      b.ranges.push([eid, start, ix.length]);
    }
  });
  if (!buckets.size) throw new Error('В IFC не найдена 3D-геометрия.');
  const { placement, crs } = ifcPlacement(api, id);
  checkCoordinates(crs);
  const origin = viewOrigin || new THREE.Vector3().setFromMatrixPosition(placement);
  const group = new THREE.Group();
  group.name = file.name;
  group.matrixAutoUpdate = false;
  group.matrix.copy(placement);
  for (let i = 0; i < 3; i++) group.matrix.elements[12 + i] -= origin.getComponent(i);
  const byId = new Map(); // id → [[mesh, start, count]]
  const ifc = { api, id, byId, count: ids.size, elements: new Map() };
  for (const b of buckets.values()) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(b.nrm, 3));
    geo.setIndex(b.pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(b.idx, 1) : new THREE.Uint16BufferAttribute(b.idx, 1));
    const mat = new THREE.MeshLambertMaterial({ color: new THREE.Color(b.c.x, b.c.y, b.c.z), transparent: b.c.w < 0.999, opacity: b.c.w, side: THREE.DoubleSide, depthWrite: b.c.w >= 0.999 });
    const mesh = new THREE.Mesh(geo, mat);
    // для выбора по треугольнику: отсортированные начала диапазонов
    mesh.userData.ranges = b.ranges;
    mesh.userData.originalRanges = b.ranges;
    mesh.userData.ifc = ifc;
    b.ranges.forEach(([eid, s, n]) => { if (!byId.has(eid)) byId.set(eid, []); byId.get(eid).push([mesh, s, n]); });
    group.add(mesh);
  }
  for (const eid of byId.keys()) ifcTarget(ifc, eid);
  busy(true, 'Читаю структуру…');
  await buildIfcTree(ifc, file.name);
  model = { kind: 'ifc', name: file.name, units: 'м', ifc, crs };
  viewOrigin = origin;
  root.add(group);
}
function ifcTarget(ifc, eid) {
  if (!ifc.elements.has(eid)) ifc.elements.set(eid, { ifc, eid });
  return ifc.elements.get(eid);
}
function ifcElementFromHit(hit) {
  const r = hit.object.userData.ranges; if (!r) return null;
  const t = hit.faceIndex * 3; let lo = 0, hi = r.length - 1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (r[mid][1] <= t) lo = mid + 1; else hi = mid - 1; }
  return hit.object.userData.ifc.elements.get(r[hi]?.[0]);
}
function updateIfcVisibility(meshes) {
  for (const mesh of meshes) {
    const { geometry, userData } = mesh;
    const index = geometry.index;
    const original = userData.originalIndex ??= index.array.slice();
    let offset = 0;
    const ranges = [];
    for (const [id, start, count] of userData.originalRanges) {
      if (hiddenIfc.has(userData.ifc.elements.get(id))) continue;
      index.array.set(original.subarray(start, start + count), offset);
      ranges.push([id, offset, count]);
      offset += count;
    }
    userData.ranges = ranges;
    geometry.setDrawRange(0, offset);
    index.needsUpdate = true;
  }
}
function highlightIfc({ ifc, eid }) {
  const parts = ifc.byId.get(eid) || [];
  for (const [mesh, s, n] of parts) {
    const src = mesh.userData.originalIndex || mesh.geometry.index.array;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', mesh.geometry.attributes.position);
    g.setIndex(new THREE.BufferAttribute(src.slice(s, s + n), 1));
    const h = new THREE.Mesh(g, hlMat);
    mesh.updateWorldMatrix(true, false);
    h.matrixAutoUpdate = false;
    h.matrix.copy(mesh.matrixWorld);
    h.renderOrder = 5; hlGroup.add(h);
  }
}
const ifcName = (api, id, eid) => { try { const l = api.GetLine(id, eid); return l?.Name?.value || l?.LongName?.value || ''; } catch { return ''; } };
const ifcType = (api, eid, id) => { try { return api.GetNameFromTypeCode(api.GetLineType(id, eid)); } catch { return ''; } };
const PRETTY = (t) => (t || '').replace(/^IFC/, 'Ifc').replace(/(?<=Ifc)([A-Z])([A-Z]+)/, (m, a, b) => a + b.toLowerCase());
async function selectIfc(target) {
  clearSelection(); if (!target) return;
  const { ifc: { api, id }, eid } = target;
  selected = { target }; if (!hiddenIfc.has(target)) highlightIfc(target);
  const li = document.querySelector(`#tree [data-eid="${eid}"][data-ifc="${id}"]`);
  if (li) { li.classList.add('on'); li.closest('details')?.setAttribute('open', ''); li.scrollIntoView({ block: 'nearest' }); }
  const line = api.GetLine(id, eid);
  const base = [['Класс', ifcType(api, eid, id)], ['Имя', line.Name?.value || '—'], ['GlobalId', line.GlobalId?.value || '—']];
  if (line.ObjectType?.value) base.push(['Тип', line.ObjectType.value]);
  if (line.Tag?.value) base.push(['Метка', line.Tag.value]);
  const groups = [['Элемент', base]];
  try {
    const sets = await api.properties.getPropertySets(id, eid, true, false);
    for (const s of sets) {
      const rows = [];
      (s.HasProperties || []).forEach((p) => { const val = p.NominalValue?.value ?? p.EnumerationValues?.map((x) => x.value).join(', '); if (p.Name?.value) rows.push([p.Name.value, val ?? '—']); });
      (s.Quantities || []).forEach((q) => { const val = q.LengthValue ?? q.AreaValue ?? q.VolumeValue ?? q.CountValue ?? q.WeightValue; if (q.Name?.value) rows.push([q.Name.value, val?.value != null ? +(+val.value).toFixed(3) : '—']); });
      if (rows.length) groups.push([s.Name?.value || 'Набор свойств', rows]);
    }
  } catch (e) { console.warn(e); }
  if (selected?.target === target) props(groups);
}
async function buildIfcTree(ifc, name) {
  const { api, id } = ifc;
  const tree = await api.properties.getSpatialStructure(id, false);
  const make = (node, depth) => {
    const kids = node.children || [];
    const li = document.createElement('li');
    const t = PRETTY(node.type || ifcType(api, node.expressID, id));
    const nm = ifcName(api, id, node.expressID);
    const spatial = /SITE|BUILDING|STOREY|PROJECT|SPACE|ZONE/i.test(node.type || '');
    if (kids.length) {
      li.innerHTML = `<details${depth < 3 ? ' open' : ''}><summary><b>${esc(t)}</b> ${esc(nm)} <small>${kids.length}</small></summary><ul></ul></details>`;
      const ul = li.querySelector('ul');
      const add = () => {
        if (ul.childElementCount) return;
        // элементы этажа группируем по классам, иначе списки на тысячи строк
        const sp = kids.filter((k) => (k.children || []).length || /SPACE|STOREY|BUILDING|SITE/i.test(k.type));
        const el = kids.filter((k) => !sp.includes(k));
        sp.forEach((k) => ul.appendChild(make(k, depth + 1)));
        const byType = new Map(); el.forEach((k) => { const tt = PRETTY(k.type); if (!byType.has(tt)) byType.set(tt, []); byType.get(tt).push(k); });
        [...byType].sort((a, b) => a[0].localeCompare(b[0])).forEach(([tt, arr]) => {
          const g = document.createElement('li');
          g.innerHTML = `<details><summary>${esc(tt)} <small>${arr.length}</small></summary><ul></ul></details>`;
          const gu = g.querySelector('ul');
          g.querySelector('details').addEventListener('toggle', () => {
            if (gu.childElementCount) return;
            arr.slice(0, 3000).forEach((k) => { const x = document.createElement('li'); x.className = 'leaf'; bindIfcRow(x, ifc, k.expressID); x.textContent = ifcName(api, id, k.expressID) || `#${k.expressID}`; x.onclick = () => selectIfc(ifcTarget(ifc, k.expressID)); gu.appendChild(x); });
          }, { once: true });
          ul.appendChild(g);
        });
      };
      if (depth < 3) add(); else li.querySelector('details').addEventListener('toggle', add, { once: true });
      if (!spatial) { bindIfcRow(li, ifc, node.expressID); li.querySelector('summary').addEventListener('click', () => selectIfc(ifcTarget(ifc, node.expressID))); }
    } else {
      li.className = 'leaf'; bindIfcRow(li, ifc, node.expressID); li.innerHTML = `<b>${esc(t)}</b> ${esc(nm)}`; li.onclick = () => selectIfc(ifcTarget(ifc, node.expressID));
    }
    return li;
  };
  const ul = document.createElement('ul');
  const top = document.createElement('li');
  top.innerHTML = `<details open><summary>${esc(name)}</summary><ul></ul></details>`;
  if (tree) top.querySelector('ul').appendChild(make(tree, 0));
  ul.appendChild(top); $('#tree').appendChild(ul);
}

// ---------- свойства ----------
function props(groups) {
  $('#props').innerHTML = groups.map(([title, rows]) => `<details open><summary>${esc(title)}</summary><table>${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table></details>`).join('');
}

// ---------- прочее ----------
$('#btnShot').onclick = () => { const a = document.createElement('a'); a.href = renderer.domElement.toDataURL('image/png'); a.download = (model?.name || 'model').replace(/\.[^.]+$/, '') + '.png'; a.click(); };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { clearSelection(); if (measuring) $('#btnMeasure').click(); clearMeasure(); } if (e.key === 'f' && !e.target.closest('input,select')) fit(); });
window.__viewer = { openFiles, get model() { return model; }, THREE, root, selectIfc: (eid) => model?.ifc && selectIfc(ifcTarget(model.ifc, eid)) };
