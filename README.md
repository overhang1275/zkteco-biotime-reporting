# ZKTeco BioTime Reporting

Aplicación autoalojada para consultar asistencias de ZKTeco BioTime y generar papeletas y exportaciones. BioTime sigue siendo el origen de los datos; esta aplicación no administra empleados ni registra checadas.

> **Estado:** en desarrollo. Antes de usarla en producción, valida la instalación, HTTPS, permisos de lectura de BioTime y recuperación de respaldos en el servidor de destino.

## Funciones

- Consulta empleados, departamentos y marcajes desde PostgreSQL BioTime.
- Genera PDF, XLSX, CSV y JSON.
- Administra plantillas PDF con un editor SVG y vista previa con datos sintéticos.
- Configura reglas de exportación y consulta trabajos de generación.
- Usa SQLite para la configuración propia y los trabajos.

La interfaz está en español. La aplicación y el worker se ejecutan como procesos Node.js locales; **no requiere Docker**.

## Requisitos

- Node.js 24.x y npm.
- PostgreSQL BioTime accesible desde el servidor de la aplicación.
- Un usuario PostgreSQL dedicado, limitado a los permisos de lectura necesarios.

## Iniciar en desarrollo

```sh
npm ci
cp .env.example .env
```

Genera secretos aleatorios distintos y colócalos en `.env`. La clave de cifrado debe ser exactamente 32 bytes codificados como base64url; consérvala separada y segura, pues también se necesita para recuperar la conexión BioTime desde un respaldo.

```sh
node -e 'const c=require("node:crypto"); console.log("AUTH_SECRET="+c.randomBytes(48).toString("base64url")); console.log("SETUP_SECRET="+c.randomBytes(48).toString("base64url")); console.log("CREDENTIAL_ENCRYPTION_KEY="+c.randomBytes(32).toString("base64url"))'
```

Migra la base local y abre dos terminales:

```sh
npm run db:migrate
npm run dev
```

```sh
npm run worker
```

Abre `http://localhost:3000/setup` y usa el valor de `SETUP_SECRET` configurado en `.env`. El asistente crea el primer administrador, prueba la conexión de lectura y carga los departamentos. No hay credenciales predeterminadas.

Para generar una versión de producción, usa `npm run build` y ejecuta `npm run start` y `npm run worker` como procesos separados. Se requiere un proxy HTTPS y un supervisor de procesos configurados en el servidor. Esta aplicación no incluye Docker ni instala automáticamente esos servicios.

## Instalación en Proxmox VE

Cuando el repositorio público esté disponible, el instalador de ejemplo creará un contenedor Debian 13 para la aplicación. Solicita el origen HTTPS que ya sirve el proxy inverso; el proxy y las reglas de firewall se configuran por separado.

```sh
bash -c "$(curl -fsSL https://raw.githubusercontent.com/overhang1275/zkteco-biotime-reporting/main/ct/zkteco-biotime-reporting.sh)"
```

El contenedor ejecuta la aplicación y el worker como servicios `systemd`, sin Docker. El puerto 3000 debe quedar accesible solo desde el proxy autorizado. El script y la instalación en Proxmox aún no se han probado en un host de destino.

## Usuario de lectura para BioTime

Ejecuta una sola vez en el servidor de BioTime con una cuenta administradora autorizada. Si el rol ya existe, no repitas `CREATE ROLE`; revisa sus permisos actuales. Sustituye `<host>` por el servidor correspondiente. No uses la cuenta administradora en la aplicación.

```sh
psql -h <host> -U <administrador> -d biotime
```

En `psql`, crea el rol y otorga acceso únicamente a las tablas que utiliza la aplicación:

```sql
CREATE ROLE biotime_reader LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT CONNECT ON DATABASE biotime TO biotime_reader;
GRANT USAGE ON SCHEMA public TO biotime_reader;
GRANT SELECT ON TABLE
  public.personnel_department,
  public.personnel_employee,
  public.personnel_position,
  public.iclock_transaction
TO biotime_reader;
```

Define la contraseña interactivamente dentro de `psql`; el cliente la solicita dos veces sin mostrarla:

```text
\password biotime_reader
```

No uses `\password` en el editor SQL de una aplicación gráfica: es un comando de `psql`, no SQL. En un cliente gráfico, establece la contraseña desde la pantalla de edición del rol. No revoques permisos de `PUBLIC` como parte de esta instalación: podría afectar a otros usuarios de BioTime.

## Alcance y estado

BioTime conserva la autoridad sobre empleados y checadas. La aplicación conecta a PostgreSQL en modo de lectura y utiliza SQLite para su configuración y trabajos. No es un ERP ni un sistema de nómina.

La ejecución en producción requiere Node.js 24, almacenamiento local persistente para SQLite y recursos, un proxy HTTPS y supervisión de los procesos web y worker. La instalación y recuperación deben probarse en el host de destino antes de usar datos reales.
