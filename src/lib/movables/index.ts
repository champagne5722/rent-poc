export { MOVABLE_QUANTITY_MAX, MOVABLE_TEXT_MAX, createMovable, getMovable, registerMovable, updateMovable } from './repository';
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
  RegisterMovableInput,
  RegisterMovableResult,
  UpdateMovableInput,
  UpdateMovableResult,
} from './repository';
