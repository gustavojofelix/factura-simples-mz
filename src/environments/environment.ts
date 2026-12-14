export const environment = {
  production: false,
  // Domínio raiz: cada conta é servida em <slug>.<rootDomain>.
  rootDomain: "localhost",
  // Redirecciona entre <slug>.<rootDomain> após o login. Em dev fica desligado:
  // os browsers não partilham cookies em .localhost, por isso a sessão perdia-se.
  subdomainRouting: false,
  // Origem da aplicação POS no seu próprio domínio (ex.: "https://pos.exemplo.com").
  // Vazio = o POS abre dentro desta aplicação, em /pos (comportamento actual).
  posOrigin: "",
  // Cloudflare Turnstile (anti-robôs no registo, login e recuperação). Vazio =
  // desligado. A mesma verificação tem de estar activa no Supabase
  // (Authentication → Attack Protection), com a chave secreta correspondente.
  turnstileSiteKey: "",
  supabaseUrl: "https://ycpnmwlkfolsaubndznj.supabase.co",
  supabaseKey:
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InljcG5td2xrZm9sc2F1Ym5kem5qIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjYwNzQ1MzQsImV4cCI6MjA4MTY1MDUzNH0.EFqcdmDrTKNweg1cD-cLHZBeSIiRnRPFB9jYtjUMK7U",
};
