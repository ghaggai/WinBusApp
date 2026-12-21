/** Errors the UI can show directly to the shop owner. */

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

export class NotFoundError extends Error {
  constructor(what: string) {
    super(`${what} was not found`);
    this.name = 'NotFoundError';
  }
}

export class InsufficientStockError extends Error {
  constructor(
    public readonly itemName: string,
    public readonly available: number,
    public readonly requested: number,
  ) {
    super(`Not enough stock for ${itemName}: ${available} left, ${requested} needed`);
    this.name = 'InsufficientStockError';
  }
}

export class PermissionError extends Error {
  constructor(message = 'You do not have permission to do that') {
    super(message);
    this.name = 'PermissionError';
  }
}

export function requirePositiveInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new ValidationError(`${label} must be a whole number greater than 0`);
  }
  return value;
}

export function requireNonNegativeInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new ValidationError(`${label} must be a whole number, 0 or more`);
  }
  return value;
}

export function cleanText(value: string | null | undefined): string | null {
  const t = (value ?? '').trim();
  return t === '' ? null : t;
}
