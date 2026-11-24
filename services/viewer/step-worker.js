const library = 'https://cdn.jsdelivr.net/npm/occt-import-js@0.0.23/dist/';

self.onmessage = async ({ data: buffer }) => {
  try {
    importScripts(library + 'occt-import-js.js');
    const occt = await occtimportjs({ locateFile: (path) => library + path });
    const result = occt.ReadStepFile(new Uint8Array(buffer), { linearUnit: 'meter' });
    if (!result.success || !result.meshes.some((mesh) => mesh.index.array.length)) {
      throw new Error('В STEP-файле не найдена геометрия для просмотра.');
    }

    const transfers = [];
    const meshes = result.meshes.map((mesh) => {
      const position = Float32Array.from(mesh.attributes.position.array);
      const normal = mesh.attributes.normal && Float32Array.from(mesh.attributes.normal.array);
      const index = Uint32Array.from(mesh.index.array);
      const color = mesh.color;
      let colors;
      if (mesh.brep_faces.some((face) => face.color)) {
        colors = new Float32Array(position.length);
        const base = color || [0.371, 0.456, 0.558];
        for (let i = 0; i < colors.length; i += 3) colors.set(base, i);
        // OCCT экспортирует отдельные вершины для каждой грани.
        for (const face of mesh.brep_faces) {
          if (!face.color) continue;
          for (let i = face.first * 3; i < (face.last + 1) * 3; i++) {
            colors.set(face.color, index[i] * 3);
          }
        }
        transfers.push(colors.buffer);
      }
      transfers.push(position.buffer, index.buffer);
      if (normal) transfers.push(normal.buffer);
      return { name: mesh.name, color, colors, position, normal, index };
    });
    self.postMessage({ root: result.root, meshes }, transfers);
  } catch (error) {
    self.postMessage({ error: error.message || 'Не удалось прочитать STEP-файл.' });
  }
};
