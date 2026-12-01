import { init, quickSummary, openRvtBytes, buildSceneGraph, modelToGlb } from './vendor/rvt/rvt.js';

self.onmessage = async ({ data: buffer }) => {
  try {
    self.postMessage({ progress: 'Загружаю модуль RVT…' });
    await init();
    const bytes = new Uint8Array(buffer);
    const { version } = quickSummary(bytes);
    self.postMessage({ progress: 'Читаю элементы Revit…' });
    const { model, diagnostics } = openRvtBytes(bytes, 'geometry', null);
    self.postMessage({ progress: 'Строю 3D-модель…' });
    const unresolved = diagnostics.skipped?.find((item) => item.reason === 'unsupported_geometry_unresolved_host');
    const unresolvedNames = new Set(unresolved?.sample_names);
    const windowCount = diagnostics.exported?.by_ifc_type?.get('IFCWINDOW');
    const allWindowHostsUnresolved = windowCount > 0 && unresolved?.classes?.get('IFCWINDOW') === windowCount;
    const elements = new Map();
    const collect = (node, level) => {
      if (node.ifc_type === 'IFCBUILDINGSTOREY') level = node.name;
      if (Number.isInteger(node.entity_index)) {
        const element = { name: node.name, type: node.ifc_type, level };
        if (element.type === 'IFCSLAB') {
          const properties = model.entities[node.entity_index]?.property_set?.properties || [];
          const value = (name) => properties.find((item) => item.name === name)?.value?.value;
          element.boundsOnly = value('BodySource') === 'partition_element_record_bbox' && value('ProfileResolved') === false;
        }
        if (element.type === 'IFCWINDOW') element.openingUnresolved = allWindowHostsUnresolved || unresolvedNames.has(node.name);
        elements.set(node.entity_index, element);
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
