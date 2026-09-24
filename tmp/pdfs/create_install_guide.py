from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Preformatted, KeepTogether, HRFlowable
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import cm
from xml.sax.saxutils import escape
from pathlib import Path
out=Path('output/pdf/guia-instalacion-limpia-algocredito.pdf')
styles=getSampleStyleSheet()
styles.add(ParagraphStyle(name='TitleX',parent=styles['Title'],fontName='Helvetica-Bold',fontSize=17,leading=21,textColor=colors.HexColor('#15324F'),spaceAfter=8))
styles.add(ParagraphStyle(name='SubX',parent=styles['Normal'],fontSize=9,leading=13,textColor=colors.HexColor('#475569'),spaceAfter=13))
styles.add(ParagraphStyle(name='H2X',parent=styles['Heading2'],fontSize=10.3,leading=12.5,textColor=colors.HexColor('#125B78'),spaceBefore=7,spaceAfter=3))
styles.add(ParagraphStyle(name='BodyX',parent=styles['Normal'],fontSize=8.2,leading=11.3,spaceAfter=3))
styles.add(ParagraphStyle(name='CodeX',fontName='Courier',fontSize=7,leading=8.8,leftIndent=10,rightIndent=10,backColor=colors.HexColor('#F0F4F8'),borderPadding=6,spaceBefore=2,spaceAfter=5))
story=[]
def p(s): story.append(Paragraph(s,styles['BodyX']))
def h(s): story.append(Paragraph(s,styles['H2X']))
def code(s): story.append(Preformatted(s,styles['CodeX']))
story.append(Paragraph('AlgoCrédito | instalación limpia',styles['TitleX']))
story.append(Paragraph('Guía breve para Debian 12/13 · Septiembre 2026 · Ejecutar en el servidor desde la raíz del proyecto',styles['SubX']))
h('Antes de empezar')
p('Necesitas una VM Debian 12 o 13 limpia con sudo; el proyecto completo en la VM; DNS del sitio y del API apuntando al servidor; puertos 80/443 abiertos y conocer el puerto SSH real. Usa dominios HTTPS distintos para Angular y API. El instalador instala Node.js, PostgreSQL local, Ansible, Nginx y ClamAV. No los instales manualmente.')
p('<b>Si eliges CLOUD:</b> prepara los dos orígenes HTTPS reales de AlgoBack, su API key S2S y secreto HMAC. AlgoBack debe permitir en CORS el origen exacto del frontend. <b>Si eliges PostgreSQL remoto:</b> prepara la base PostgreSQL 17 y tres URL privadas: runtime, migración y respaldo (rol de respaldo distinto, con BYPASSRLS). <b>Si usas certificado propio:</b> ten listo el certificado y la llave privada.')
h('1 · Entrar al proyecto y preparar respuestas')
code('cd /ruta/al/proyecto/algocredito\nsudo install -d -o root -g root -m 0700 /etc/algocredito\nsudo install -o root -g root -m 0600 \\\n  deployment/env/install.conf.example /etc/algocredito/install.answers\nsudoedit /etc/algocredito/install.answers')
p('Sustituye <b>/ruta/al/proyecto/algocredito</b> por la ruta real. En el editor fija APP_SLUG, DOMAIN, FRONTEND_API_BASE_URL (sin /api), modo, base de datos, TLS, correo Certbot, puerto SSH y firewall. Este archivo no debe contener claves ni contraseñas.')
p('<b>CLOUD:</b> DEPLOYMENT_MODE=CLOUD, SUBSCRIPTION_BILLING_AUTHORITY=ALGOBACK, ALGOBACK_BILLING_API_BASE_URL y ALGOBACK_BILLING_MODAL_BASE_URL con orígenes HTTPS reales. <b>ON_PREMISES:</b> DEPLOYMENT_MODE=ON_PREMISES, SUBSCRIPTION_BILLING_AUTHORITY=LOCAL; deja las dos URL AlgoBack vacías y define SINGLE_TENANT_NAME. En ambos casos, DATABASE_MODE=local salvo que ya preparaste PostgreSQL remoto.')
h('2 · Revisar sin instalar')
code('sudo ./deployment/scripts/install.sh \\\n  --answers /etc/algocredito/install.answers --dry-run')
p('Comprueba que indique <b>INSTALACIÓN NUEVA</b> y que dominios, modo y base sean correctos. El modo seco no instala ni escribe configuración. En CLOUD solicita ocultos la API key y el HMAC de AlgoBack; en ON_PREMISES solicita el token inicial del owner. Tendrás que introducirlos otra vez en el paso siguiente porque el modo seco no los guarda.')
h('3 · Instalar')
code('sudo ./deployment/scripts/install.sh \\\n  --answers /etc/algocredito/install.answers')
p('Introduce los secretos cuando el instalador los solicite ocultos. En ON_PREMISES, guarda el token inicial del owner (mínimo 32 caracteres). Con base remota, introduce las tres URL de conexión. El instalador genera JWT_SECRET, REFRESH_TOKEN_PEPPER, MFA_ENCRYPTION_KEY y, con PostgreSQL local, sus contraseñas. Los secretos quedan en /etc/&lt;APP_SLUG&gt;/&lt;APP_SLUG&gt;.env con acceso restringido. No uses valores de ejemplo de AlgoBack.')
h('4 · Verificar servicio y estado')
code('sudo /usr/local/lib/algocredito/verify-installation.sh\nsudo ./deployment/scripts/status.sh')
p('La verificación debe terminar correctamente y el estado debe ser INSTALLED. Si falla una etapa, corrige la causa y repite el comando del paso 3 con las mismas respuestas: el instalador reanuda y conserva los secretos existentes.')
h('5 · Crear respaldo y probar restauración')
code('sudo /usr/local/lib/algocredito/backup.sh\nsudo /usr/local/lib/algocredito/restore.sh --test \\\n  /var/backups/algocredito/database/$(ls -t \\\n  /var/backups/algocredito/database | head -1)')
p('El último comando aplica a PostgreSQL local. Para PostgreSQL remoto, restore.sh --test requiere un archivo de entorno root-only con una URL de prueba cuyo rol tenga CREATEDB; consulta deployment/README.md antes de ejecutarlo. Comprueba también desde navegador el frontend HTTPS y el API HTTPS configurados.')
h('Referencia y límites')
p('Fuentes del repositorio: deployment/OPERACION.md, deployment/README.md, deployment/env/install.conf.example y deployment/scripts/install.sh. Este procedimiento instala una instancia nueva; no borra una instalación existente. El archivo de respuestas se conserva para reanudación y futuras actualizaciones.')
def footer(c,d):
 c.setStrokeColor(colors.HexColor('#D6E2EA')); c.line(1.6*cm,1.6*cm,A4[0]-1.6*cm,1.6*cm)
 c.setFont('Helvetica',7); c.setFillColor(colors.HexColor('#64748B')); c.drawString(1.6*cm,1.27*cm,'AlgoCrédito · instalación limpia'); c.drawRightString(A4[0]-1.6*cm,1.27*cm,str(d.page))
SimpleDocTemplate(str(out),pagesize=A4,rightMargin=1.6*cm,leftMargin=1.6*cm,topMargin=1.3*cm,bottomMargin=1.75*cm,title='Guía de instalación limpia de AlgoCrédito',author='Codex').build(story,onFirstPage=footer,onLaterPages=footer)
print(out)
