import type { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';

import { decodeMultipartName } from '../uploads/upload-files';
import { multerExceptionFilterFor } from '../uploads/multer-exception.filter';
import { MAX_UPLOAD_BYTES } from './upload-parse';

// In memory (no `storage`): the file is read once into evidence and never written anywhere. The kind of file is decided from its name and bytes by parseUpload,
// which answers with a reason the owner can act on, so the filter here only has to let it through and cap its size.
export const vectorUploadMulterConfig: MulterOptions = {
  fileFilter: (_req, file, callback) => {
    file.originalname = decodeMultipartName(file.originalname);
    callback(null, true);
  },
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
};

export const VectorUploadMulterExceptionFilter = multerExceptionFilterFor(
  MAX_UPLOAD_BYTES,
  (mb) => `Файл больше ${mb} МБ`,
);
