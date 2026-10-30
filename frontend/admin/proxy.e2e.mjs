// Proxy del servidor de desarrollo hacia el API del panel en E2E (puerto por variable).
export default {
  '/admin-api': { target: `http://127.0.0.1:${process.env.ADMIN_E2E_API_PORT ?? '4310'}`, secure: false, changeOrigin: false, xfwd: false }
};
