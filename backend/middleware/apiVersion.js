// API versioning. Every endpoint lives under /api/v<N>. Requests for any other
// path under /api (an unknown version or an old unversioned alias such as
// /api/content) get a clear 404 naming the supported versions, and every
// versioned response carries an API-Version header.
//
// To add v2 later: mount the v2 routers under /api/v2 and add "v2" here; keep
// v1 working until clients have moved, then mark it with a Deprecation header.
export const SUPPORTED_API_VERSIONS = ['v1'];

// Mounted with app.use('/api', apiVersion), so req.path is the part after /api.
export const apiVersion = (req, res, next) => {
  const version = req.path.split('/')[1];
  if (SUPPORTED_API_VERSIONS.includes(version)) {
    res.set('API-Version', version);
    return next();
  }
  return res.status(404).json({
    success: false,
    message: `Unsupported API version. Use /api/${SUPPORTED_API_VERSIONS.at(-1)}/...`,
    supportedVersions: SUPPORTED_API_VERSIONS,
  });
};
