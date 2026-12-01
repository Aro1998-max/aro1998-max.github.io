import * as THREE from 'three';

const MAX_WALL_DISTANCE = 0.45;
const EPSILON = 1e-6;
const EMPTY_PANEL = /^(пустая системная панель|empty system panel):\1(?::\d+)?$/i;
const GLASS_MATERIAL = /(?:^|[^\p{L}])(?:glass|остекление|стекло)(?:$|[^\p{L}])/iu;

export function isEmptyRvtPanel(element) {
  return element?.type === 'IFCPLATE' && EMPTY_PANEL.test(element.name);
}

export function outlineRvtSlab(mesh) {
  const source = mesh.material;
  if (Array.isArray(source)) return;
  mesh.material = source.clone();
  mesh.material.visible = false;
  mesh.userData.outlineOnly = true;
  const edges = new THREE.EdgesGeometry(mesh.geometry);
  const lines = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: 0x8292a1, transparent: true, opacity: 0.55 }));
  mesh.add(lines);
  return source;
}

function openingFromWindow(mesh) {
  const geometry = mesh.geometry;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const bounds = geometry.boundingBox;
  const sizes = bounds.getSize(new THREE.Vector3()).toArray();
  const axes = [0, 1, 2].sort((a, b) => sizes[a] - sizes[b]);
  const axis = axes[0];
  if (sizes[axes[0]] > sizes[axes[1]] * 0.3) return null;
  const scale = new THREE.Vector3().setFromMatrixScale(mesh.matrixWorld);
  if (axes.slice(1).some((i) => sizes[i] * scale.getComponent(i) < 0.2 || sizes[i] * scale.getComponent(i) > 8)) return null;
  const direction = new THREE.Vector3().setComponent(axis, 1).transformDirection(mesh.matrixWorld);
  if (Math.abs(direction.y) > 0.2) return null;
  const localCenter = bounds.getCenter(new THREE.Vector3());
  const center = localCenter.clone().applyMatrix4(mesh.matrixWorld);
  const halfDepth = MAX_WALL_DISTANCE / scale.getComponent(axis);
  const box = bounds.clone();
  box.min.setComponent(axis, localCenter.getComponent(axis) - halfDepth);
  box.max.setComponent(axis, localCenter.getComponent(axis) + halfDepth);
  const planes = [];
  for (let i = 0; i < 3; i++) {
    planes.push(new THREE.Plane(new THREE.Vector3().setComponent(i, 1), -box.min.getComponent(i)).applyMatrix4(mesh.matrixWorld));
    planes.push(new THREE.Plane(new THREE.Vector3().setComponent(i, -1), box.max.getComponent(i)).applyMatrix4(mesh.matrixWorld));
  }
  return { center, direction, planes };
}

function openingFromGlassPanel(mesh) {
  const { position } = mesh.geometry.attributes;
  const index = mesh.geometry.index;
  if (!position || position.count > 20000) return null;
  const vertices = Array.from({ length: position.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld));
  const at = (i) => vertices[index ? index.getX(i) : i];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), normal = new THREE.Vector3(), direction = new THREE.Vector3();
  let largestFace = 0;
  for (let i = 0, count = index?.count ?? vertices.length; i + 2 < count; i += 3) {
    a.subVectors(at(i + 1), at(i));
    b.subVectors(at(i + 2), at(i));
    normal.crossVectors(a, b);
    const area = normal.lengthSq();
    if (area <= largestFace || normal.y * normal.y > area * 0.04) continue;
    largestFace = area;
    direction.copy(normal).setY(0).normalize();
  }
  if (!largestFace) return null;
  const up = new THREE.Vector3(0, 1, 0);
  const axes = [up.clone().cross(direction), up, direction];
  const limits = axes.map((axis) => {
    let min = Infinity, max = -Infinity;
    for (const point of vertices) {
      const projection = point.dot(axis);
      min = Math.min(min, projection);
      max = Math.max(max, projection);
    }
    return { min, max };
  });
  const [width, height, thickness] = limits.map(({ min, max }) => max - min);
  if (width < 0.2 || height < 0.2 || width > 8 || height > 8 || thickness > Math.min(0.3, width * 0.3, height * 0.3)) return null;
  const center = new THREE.Vector3();
  axes.forEach((axis, i) => center.addScaledVector(axis, (limits[i].min + limits[i].max) / 2));
  const depth = center.dot(direction);
  limits[2] = { min: depth - MAX_WALL_DISTANCE, max: depth + MAX_WALL_DISTANCE };
  const planes = axes.flatMap((axis, i) => [new THREE.Plane(axis, -limits[i].min), new THREE.Plane(axis.clone().negate(), limits[i].max)]);
  return { center, direction, planes };
}

export async function approximateRvtOpenings(scene) {
  scene.updateMatrixWorld(true);
  const glazing = [], walls = [];
  scene.traverse((mesh) => {
    if (!mesh.isMesh || Array.isArray(mesh.material)) return;
    const element = mesh.userData.rvt;
    if (mesh.material.transparent && mesh.material.opacity > 0) {
      if (element?.type === 'IFCWINDOW' && element.openingUnresolved) glazing.push({ mesh, findOpening: openingFromWindow });
      if (element?.type === 'IFCPLATE' && GLASS_MATERIAL.test(mesh.material.name)) glazing.push({ mesh, findOpening: openingFromGlassPanel });
    }
    if (element?.type === 'IFCWALL' && !mesh.material.transparent && Object.keys(mesh.geometry.attributes).every((key) => key === 'position' || key === 'normal')) {
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      walls.push({ mesh, box: mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld), openings: [] });
    }
  });

  const ray = new THREE.Raycaster();
  ray.far = 2 * MAX_WALL_DISTANCE;
  let count = 0;
  for (const { mesh, findOpening } of glazing) {
    const opening = findOpening(mesh);
    if (!opening) continue;
    const { center, direction, planes } = opening;
    ray.set(center.clone().addScaledVector(direction, -MAX_WALL_DISTANCE), direction);
    let matched = false;
    for (const wall of walls) {
      if (wall.box.distanceToPoint(center) > MAX_WALL_DISTANCE || !ray.ray.intersectsBox(wall.box)) continue;
      const normalMatrix = new THREE.Matrix3().getNormalMatrix(wall.mesh.matrixWorld);
      const overlap = ray.intersectObject(wall.mesh, false).some((hit) => hit.face && Math.abs(hit.face.normal.clone().applyNormalMatrix(normalMatrix).dot(direction)) > 0.95);
      if (!overlap) continue;
      wall.openings.push(planes);
      matched = true;
    }
    if (matched) count++;
  }

  const changes = [];
  for (const { mesh, openings } of walls) {
    if (!openings.length) continue;
    const toLocal = mesh.matrixWorld.clone().invert();
    const geometry = cutWall(mesh.geometry, openings.map((planes) => planes.map((plane) => plane.clone().applyMatrix4(toLocal))));
    if (geometry) changes.push({ mesh, geometry, original: mesh.geometry });
    if (changes.length && changes.length % 40 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return { changes, count };
}

function partitionPolygon(polygon, plane) {
  const inside = [], outside = [];
  let previous = polygon.at(-1);
  let previousDistance = plane.distanceToPoint(previous.position) - EPSILON;
  for (const current of polygon) {
    const distance = plane.distanceToPoint(current.position) - EPSILON;
    if ((distance >= 0) !== (previousDistance >= 0)) {
      const t = previousDistance / (previousDistance - distance);
      const crossing = {
        position: previous.position.clone().lerp(current.position, t),
        normal: previous.normal.clone().lerp(current.normal, t).normalize(),
      };
      inside.push(crossing); outside.push(crossing);
    }
    (distance >= 0 ? inside : outside).push(current);
    previous = current;
    previousDistance = distance;
  }
  return { inside, outside };
}

function subtractOpening(polygon, planes) {
  if (planes.some((plane) => polygon.every(({ position }) => plane.distanceToPoint(position) < EPSILON))) return [polygon];
  const outsidePieces = [];
  let remaining = polygon;
  for (const plane of planes) {
    const { inside, outside } = partitionPolygon(remaining, plane);
    if (inside.length < 3) return [polygon];
    if (outside.length >= 3) outsidePieces.push(outside);
    remaining = inside;
  }
  return outsidePieces;
}

function cutWall(input, openings) {
  if (!input.attributes.normal) input.computeVertexNormals();
  const { position, normal } = input.attributes;
  const indices = input.index;
  const vertices = [], normals = [];
  const vertexAt = (offset) => {
    const index = indices ? indices.getX(offset) : offset;
    return { position: new THREE.Vector3().fromBufferAttribute(position, index), normal: new THREE.Vector3().fromBufferAttribute(normal, index) };
  };
  let changed = false;
  const count = indices ? indices.count : position.count;
  for (let i = 0; i < count; i += 3) {
    const triangle = [vertexAt(i), vertexAt(i + 1), vertexAt(i + 2)];
    let pieces = [triangle];
    for (const opening of openings) pieces = pieces.flatMap((polygon) => subtractOpening(polygon, opening));
    if (pieces.length !== 1 || pieces[0] !== triangle) changed = true;
    for (const polygon of pieces) {
      for (let j = 1; j < polygon.length - 1; j++) {
        for (const point of [polygon[0], polygon[j], polygon[j + 1]]) {
          vertices.push(point.position.x, point.position.y, point.position.z);
          normals.push(point.normal.x, point.normal.y, point.normal.z);
        }
      }
    }
  }
  if (!changed || !vertices.length) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  return geometry;
}
