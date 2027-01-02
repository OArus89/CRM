import type { Vehicle, VehicleReading } from '@motoservice/contracts';
import { isVehicleCategory } from '@motoservice/domain';
import { fill, formatCalendarDate, formatReading, ru } from '@motoservice/i18n';

/**
 * What a vehicle is called on its card and in lists (docs/modules/vehicles.md, Web): its make and
 * model, then its year, such as «Honda CB500X, 2021». Its category stands in for a make and model
 * it lacks.
 */
export function vehicleTitle(
  vehicle: Pick<Vehicle, 'category' | 'make' | 'model' | 'year'>,
): string {
  const name = [vehicle.make, vehicle.model]
    .filter((part): part is string => part !== null && part.trim() !== '')
    .join(' ');
  const title = name === '' ? categoryName(vehicle.category) : name;
  return vehicle.year === null
    ? title
    : fill(ru.app.vehicles.titleWithYear, { title, year: vehicle.year });
}

/** A category's name. A code from a newer server is shown as `other`. */
export function categoryName(category: string): string {
  return ru.app.vehicles.categories[isVehicleCategory(category) ? category : 'other'];
}

/** The name of a reading's type. A type from a newer server is shown by its code. */
export function readingTypeName(type: string): string {
  return Object.hasOwn(ru.app.vehicles.readingTypes, type)
    ? ru.app.vehicles.readingTypes[type as keyof typeof ru.app.vehicles.readingTypes]
    : type;
}

/** The name of a reading's unit. A unit from a newer server is shown by its code. */
export function unitName(unit: string): string {
  return Object.hasOwn(ru.app.vehicles.unitNames, unit)
    ? ru.app.vehicles.unitNames[unit as keyof typeof ru.app.vehicles.unitNames]
    : unit;
}

/** The newest reading of a type, as a vehicle's card shows it: its type, value, unit and date. */
export function latestReadingText(reading: VehicleReading): string {
  return fill(ru.app.vehicles.readings.latest, {
    type: readingTypeName(reading.type),
    value: formatReading(reading.value, reading.unit),
    date: formatCalendarDate(reading.takenOn),
  });
}
