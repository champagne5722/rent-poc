export { hostedMovableInspections, hostedMovableRepairs } from './hosted-records';
export type { MovableInspection } from './hosted-records';
export { countAssets, listAssets } from './inventory';
export type { Asset, AssetFilter, AssetHolder, AssetRef, AssetUnit } from './inventory';
export { listMovableRows } from './list';
export type { MovableListRow } from './list';
export { annexMovables, equipmentByUnit, ownerMovablesForCase } from './equipment';
export type { OnBehalfMovable } from './equipment';
export { MOVABLE_QUANTITY_MAX, MOVABLE_TEXT_MAX, createMovable, getMovable, movableUnitFailure, registerMovable, updateMovable } from './repository';
export type { WriteClock } from './clock';
export { HOLDING_MODES, JOINT_BASES, movableHoldings, replaceMovableHoldings } from './holdings';
export type { HoldingFailure, HoldingInput, HoldingMode, JointBasis, MovableHolding, ReplaceHoldingsResult, Share } from './holdings';
export { movableLineage, replaceMovable, retireMovable } from './retire';
export type { MovableLineage, ReplaceFailure, ReplaceInput, ReplaceResult, Replacement, RetireFailure, RetireInput, RetireResult } from './retire';
export {
  MAX_PHOTOS_PER_MOVABLE,
  MOVABLE_PHOTO_AREA,
  addMovablePhoto,
  checkCanAddMovablePhoto,
  findMovablePhotoFile,
  listMovablePhotos,
  removeMovablePhoto,
} from './photos';
export type {
  AddMovablePhotoResult,
  MovablePhoto,
  MovablePhotoFailure,
  MovablePhotoFile,
  RemoveMovablePhotoResult,
} from './photos';
export type {
  MovableFailure,
  MovableFields,
  MovableLinks,
  MovableUnitFailure,
  RegisterMovableInput,
  RegisterMovableResult,
  UpdateMovableInput,
  UpdateMovableResult,
} from './repository';
