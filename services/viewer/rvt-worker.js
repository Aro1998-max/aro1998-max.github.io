import { init, quickSummary, openRvtBytes, buildSceneGraph, modelToGlb } from './vendor/rvt/rvt.js';

self.onmessage = async ({ data: buffer }) => {
  try {
    self.postMessage({ progress: 'Загружаю модуль RVT…' });
    await init();
    const bytes = new Uint8Array(buffer);
    const { version } = quickSummary(bytes);
    self.postMessage({ progress: 'Читаю элементы Revit…' });
    const { model } = openRvtBytes(bytes, 'geometry', null);
    self.postMessage({ progress: 'Строю 3D-модель…' });
    const elements = new Map();
    const collect = (node, level) => {
      if (node.ifc_type === 'IFCBUILDINGSTOREY') level = node.name;
      if (Number.isInteger(node.entity_index)) {
        elements.set(node.entity_index, { name: node.name, type: node.ifc_type, level });
      }
      for (const child of node.children) collect(child, level);
    };
    collect(buildSceneGraph(model), '');
    const glb = modelToGlb(model).buffer;
    self.postMessage({ glb, version, elements }, [glb]);
  } catch (error) {
    self.postMessage({ error: error?.message || String(error) });
  }
};
