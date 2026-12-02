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

### Papeleta genérica de referencia

El repositorio incluye [`papeleta_horarios_generica.svg`](./papeleta_horarios_generica.svg), un diseño vectorial de referencia en tamaño carta horizontal para papeletas de horarios. Se puede abrir en un navegador o editor SVG y adaptar como base visual.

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

El instalador crea un contenedor Ubuntu 24.04 LTS para la aplicación y el usuario de sistema `biotime-reporting` para ejecutar los servicios sin privilegios. Solicita el origen HTTPS que ya sirve el proxy inverso; el proxy y las reglas de firewall se configuran por separado.

```sh
bash -c "$(curl -fsSL https://raw.githubusercontent.com/overhang1275/zkteco-biotime-reporting/main/ct/zkteco-biotime-reporting.sh)"
```

El instalador solicita el origen HTTPS y pregunta si BioTime usará una cuenta superusuario; por defecto requiere una cuenta de solo lectura. El contenedor ejecuta la aplicación y el worker como servicios `systemd`, sin Docker. El puerto 3000 debe quedar accesible solo desde el proxy autorizado. El script y la instalación en Proxmox aún no se han probado en un host de destino.

### Actualizar una instalación existente

Ejecuta el actualizador como `root` dentro del LXC. Si la instalación terminó, crea un respaldo verificado, prepara la nueva versión y compila antes de cambiar los servicios. Si el instalador anterior falló antes de crear los servicios, retoma esa instalación parcial conservando sus secretos. No elimina la carpeta de datos.

```sh
bash -c "$(curl -fsSL https://raw.githubusercontent.com/overhang1275/zkteco-biotime-reporting/main/install/update-zktecobiotimereporting.sh)"
```

Conserva el respaldo indicado por el actualizador hasta comprobar que puedes iniciar sesión y consultar BioTime.

## Cuenta PostgreSQL para BioTime

Se recomienda una cuenta dedicada de solo lectura. El instalador pregunta qué tipo de cuenta usar; responde `s` para permitir una cuenta superusuario o pulsa Enter para mantener la opción recomendada de solo lectura. También puedes cambiarlo con el actualizador. El valor predeterminado es `false`. La aplicación consulta BioTime dentro de transacciones PostgreSQL de solo lectura; aun así, una cuenta superusuario conserva permisos para modificar la base de datos fuera de esas transacciones. Protege el host y las credenciales.

Para cambiar una instalación existente sin ejecutar el actualizador, edita el archivo de entorno y reinicia los servicios:

```sh
sudo sed -i 's/^BIOTIME_ALLOW_SUPERUSER=false$/BIOTIME_ALLOW_SUPERUSER=true/' /etc/zkteco-biotime-reporting.env
sudo systemctl restart zkteco-biotime-reporting-app zkteco-biotime-reporting-worker
```

Si no quieres usar superusuario, crea la cuenta recomendada:

Ejecuta una sola vez en el servidor de BioTime con una cuenta administradora autorizada. Si el rol ya existe, no repitas `CREATE ROLE`; revisa sus permisos actuales. Sustituye `<host>` por el servidor correspondiente. Usa estas instrucciones si prefieres limitar la cuenta de la aplicación.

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
