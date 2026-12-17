// Preserved for explicit local recovery configurations only.
// The cloud Vite configuration never imports this module.
export const recoveryGatewayProxy = {
  "/auth/v1": { target: "http://127.0.0.1:18000", changeOrigin: false },
  "/rest/v1": { target: "http://127.0.0.1:18000", changeOrigin: false },
  "/recovery-auth": { target: "http://127.0.0.1:18000", changeOrigin: false },
  "/recovery-marketing": { target: "http://127.0.0.1:18000", changeOrigin: false },
};
