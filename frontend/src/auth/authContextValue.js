import { createContext, useContext } from 'react';

// The context object and its hook live apart from <AuthProvider> so that file only exports a component
// (React Fast Refresh requirement). Behaviour is unchanged.
export const AuthContext = createContext(null);

// Read the shared sign-in state. Must be used inside <AuthProvider>.
export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside <AuthProvider>.');
  return context;
}
