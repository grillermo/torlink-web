export function loadEnvironment(filePath = ".env"): void {
  try {
    process.loadEnvFile(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export function publicBaseUrl(host = process.env.HOST): string {
  const value = host?.trim().replace(/\/+$/, "");
  if (!value) return "https://localhost";
  return /^https?:\/\//i.test(value) ? value : `https://${value}`;
}
