import { toast } from 'react-toastify';

// App-wide toast rules (imported once in main.jsx):
// - Error messages stay a little longer (6 s) so they can be read.
// - A success message clears the error messages still on screen, so an
//   error from a first try doesn't linger after the problem is fixed.
const openErrors = new Set();

toast.onChange((item) => {
  if (item.type !== 'error') return;
  if (item.status === 'added') openErrors.add(item.id);
  else if (item.status === 'removed') openErrors.delete(item.id);
});

const showSuccess = toast.success;
const showError = toast.error;

toast.success = (content, options) => {
  openErrors.forEach((id) => toast.dismiss(id));
  openErrors.clear();
  return showSuccess(content, options);
};

toast.error = (content, options = {}) => showError(content, { autoClose: 6000, ...options });
