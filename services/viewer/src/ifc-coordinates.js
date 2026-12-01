import { Matrix4, Vector3 } from 'three';

const SI_PREFIX = { EXA: 1e18, PETA: 1e15, TERA: 1e12, GIGA: 1e9, MEGA: 1e6, KILO: 1000, HECTO: 100, DECA: 10, DECI: 0.1, CENTI: 0.01, MILLI: 0.001, MICRO: 1e-6, NANO: 1e-9, PICO: 1e-12, FEMTO: 1e-15, ATTO: 1e-18 };

export function ifcPlacement(api, id) {
  const placement = new Matrix4().fromArray(api.GetCoordinationMatrix(id)).invert();
  const schema = api.GetModelSchema(id);
  if (!schema.startsWith('IFC4')) return { placement, crs: '' };

  const byType = (name) => {
    const type = api.GetTypeCodeFromName(name.toUpperCase());
    if (!type) return [];
    const ids = api.GetLineIDsWithType(id, type, false);
    return Array.from({ length: ids.size() }, (_, i) => api.GetLine(id, ids.get(i)));
  };
  const conversions = [...byType('IfcMapConversion'), ...byType('IfcMapConversionScaled')];
  const line = (reference) => reference?.value != null ? api.GetLine(id, reference.value) : null;
  const modelConversion = conversions.filter((item) => line(item.SourceCRS)?.ContextType?.value?.toUpperCase() === 'MODEL');
  const candidates = modelConversion.length ? modelConversion : conversions;
  if (!candidates.length) return { placement, crs: '' };
  if (candidates.length !== 1) throw new Error('В IFC задано несколько преобразований координат для модели.');
  const conversion = candidates[0];
  const context = line(conversion.SourceCRS);
  const target = line(conversion.TargetCRS);
  const crs = target?.Name?.value?.trim().toUpperCase();
  if (!crs) throw new Error('В IFC отсутствует название общей системы координат.');

  function metresInUnit(unit, seen = new Set()) {
    if (!unit || seen.has(unit.expressID)) return NaN;
    if (unit.Name?.value === 'METRE') return unit.Prefix ? SI_PREFIX[unit.Prefix.value] : 1;
    seen.add(unit.expressID);
    const factor = line(unit.ConversionFactor);
    return factor ? factor.ValueComponent?.value * metresInUnit(line(factor.UnitComponent), seen) : NaN;
  }
  const project = byType('IfcProject')[0];
  const projectUnits = line(project?.UnitsInContext)?.Units || [];
  const lengthUnit = projectUnits.map(line).find((unit) => unit?.UnitType?.value === 'LENGTHUNIT');
  const sourceMetres = lengthUnit ? metresInUnit(lengthUnit) : 1;
  const targetMetres = target.MapUnit ? metresInUnit(line(target.MapUnit)) : sourceMetres;
  const east = conversion.Eastings?.value * targetMetres;
  const north = conversion.Northings?.value * targetMetres;
  const height = conversion.OrthogonalHeight?.value * targetMetres;
  const scale = (conversion.Scale?.value ?? 1) * targetMetres / sourceMetres;
  const x = conversion.XAxisAbscissa?.value ?? 1, y = conversion.XAxisOrdinate?.value ?? 0;
  const axisLength = Math.hypot(x, y);
  const a = x / axisLength, b = y / axisLength;
  const sx = scale * (conversion.FactorX?.value ?? 1);
  const sy = scale * (conversion.FactorY?.value ?? 1);
  const sz = scale * (conversion.FactorZ?.value ?? 1);
  if (![east, north, height, a, b, sx, sy, sz].every(Number.isFinite) || Math.min(sx, sy, sz) <= 0) {
    throw new Error('Не удалось прочитать единицы или преобразование общей системы координат IFC.');
  }

  // web-ifc: восток +X, высота +Y, север −Z.
  const mapTransform = new Matrix4().set(
    a * sx, 0, b * sy, east,
    0, sz, 0, height,
    -b * sx, 0, a * sy, -north,
    0, 0, 0, 1,
  );
  const wcs = line(context?.WorldCoordinateSystem || line(context?.ParentContext)?.WorldCoordinateSystem);
  if (wcs) {
    const direction = (ref, fallback) => {
      const ratios = line(ref)?.DirectionRatios?.map((value) => value.value);
      return new Vector3().fromArray(ratios ? [ratios[0], ratios[1], ratios[2] ?? 0] : fallback).normalize();
    };
    const coordinates = line(wcs.Location)?.Coordinates?.map((value) => value.value);
    const zAxis = direction(wcs.Axis, [0, 0, 1]);
    const xAxis = direction(wcs.RefDirection, [1, 0, 0]);
    const yAxis = new Vector3().crossVectors(zAxis, xAxis).normalize();
    xAxis.crossVectors(yAxis, zAxis);
    const [px, py, pz = 0] = coordinates || [];
    const wcsMatrix = new Matrix4().makeBasis(xAxis, yAxis, zAxis).setPosition(px * sourceMetres, py * sourceMetres, pz * sourceMetres);
    if (!wcsMatrix.elements.every(Number.isFinite) || Math.abs(wcsMatrix.determinant()) < 1e-8) throw new Error('В IFC задана некорректная система координат модели.');
    const yUp = new Matrix4().makeRotationX(-Math.PI / 2);
    mapTransform.multiply(yUp.clone().multiply(wcsMatrix.invert()).multiply(yUp.invert()));
  }
  return { placement: mapTransform.multiply(placement), crs };
}
