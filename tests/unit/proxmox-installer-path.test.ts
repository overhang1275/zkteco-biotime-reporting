import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("Community Scripts installer path", () => {
  it("matches the normalized app name expected by the CT loader", () => {
    const containerScript = readFileSync(resolve("ct/zkteco-biotime-reporting.sh"), "utf8");
    const appName = containerScript.match(/^APP="(.+)"$/m)?.[1];
    expect(appName).toBeTruthy();

    const installScript = `${appName!.toLowerCase().replace(/[^a-z0-9]/g, "")}-install.sh`;
    expect(existsSync(resolve("install", installScript))).toBe(true);
  });

  it("does not create the app directory before git clone", () => {
    const installer = readFileSync(resolve("install/zktecobiotimereporting-install.sh"), "utf8");
    expect(installer).toMatch(/useradd[^\n]*--no-create-home/);
  });

  it("includes build dependencies during production builds", () => {
    const installer = readFileSync(resolve("install/zktecobiotimereporting-install.sh"), "utf8");
    expect(installer).toMatch(/npm ci[^\n]*--include=dev/);
  });

  it("asks whether the installation will allow a BioTime superuser", () => {
    const installer = readFileSync(resolve("install/zktecobiotimereporting-install.sh"), "utf8");
    expect(installer).toMatch(/read -r -p .*superusuario/i);
    expect(installer).toMatch(/BIOTIME_ALLOW_SUPERUSER=\$ALLOW_SUPERUSER/);
    expect(installer).toMatch(/ALLOW_SUPERUSER="false"/);
  });

  it("resumes a failed first install without replacing its environment file", () => {
    const installer = readFileSync(resolve("install/zktecobiotimereporting-install.sh"), "utf8");
    expect(installer).toMatch(/fetch --depth=1 origin \+main:refs\/remotes\/origin\/main[\s\S]*reset --hard origin\/main/);
    expect(installer).toMatch(/-d "\$APP_DIR\/\.git" && -f "\$ENV_FILE"/);
    expect(installer.indexOf('-f "$ENV_FILE"')).toBeLessThan(installer.indexOf("openssl rand -hex 48"));
  });

  it("shares one systemd unit definition between install and update", () => {
    const installer = readFileSync(resolve("install/zktecobiotimereporting-install.sh"), "utf8");
    const updater = readFileSync(resolve("install/update-zktecobiotimereporting.sh"), "utf8");
    expect(installer).toContain("install/configure-systemd.sh");
    expect(updater).toContain("install/configure-systemd.sh");
    expect(existsSync(resolve("install/configure-systemd.sh"))).toBe(true);
  });
});

describe("in-place updater", () => {
  it("backs up persisted data and builds a staged release before stopping services", () => {
    const updater = readFileSync(resolve("install/update-zktecobiotimereporting.sh"), "utf8");
    expect(updater).toMatch(/npm run backup/);
    expect(updater).toContain('install -d -o "$SERVICE_USER" -g "$SERVICE_USER" -m 0700 "$(dirname "$BACKUP_DIR")"');
    expect(updater).not.toContain('install -d -o "$SERVICE_USER" -g "$SERVICE_USER" -m 0700 "$BACKUP_DIR"');
    expect(updater).toMatch(/git clone[\s\S]*npm ci --include=dev[\s\S]*npm run build/);
    expect(updater).toMatch(/npm run db:migrate/);
    expect(updater).toMatch(/¿La aplicación usará una cuenta superusuario de BioTime\?/);
    expect(updater).toMatch(/Retomando la instalación incompleta existente/);
    const stopIndex = updater.indexOf('systemctl stop "$WORKER_SERVICE"', updater.indexOf("npm run backup"));
    expect(updater.indexOf("npm run backup")).toBeLessThan(stopIndex);
    expect(updater.indexOf("npm run build")).toBeLessThan(stopIndex);
    expect(updater).not.toMatch(/rm -rf[^\n]*DATA_DIR/);
  });
});
