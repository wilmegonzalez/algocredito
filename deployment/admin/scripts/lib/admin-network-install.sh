# shellcheck shell=bash
# Orquestación del acceso privado: reutiliza render/check/apply; nunca instala VPN.
admin_network_requested() {
  [[ "$CONFIGURE_NETWORK" == true || "$CREATE_LOCAL_CERT" == true || -n "$LISTEN_ARGS$TLS_CERT$TLS_KEY" ]]
}

admin_network_prompt() { # VARIABLE MENSAJE
  [[ -t 0 ]] || admin_fail "Falta $1. Indícalo como opción; usa --defer-network si la red aún no está lista."
  local answer
  read -r -p "$2: " answer
  printf -v "$1" '%s' "$answer"
}

admin_network_options() {
  CONFIGURE_NETWORK=true
  [[ "$DEFER_NETWORK" != true ]] || admin_fail "No combines --defer-network con configuración de red."
  local tool
  for tool in ip openssl nginx nft; do
    command -v "$tool" >/dev/null || admin_fail "Falta $tool para configurar acceso privado. Instala los prerrequisitos documentados o usa --defer-network."
  done
  python3 -c 'import jinja2' 2>/dev/null || admin_fail "Falta python3-jinja2 para generar el sitio privado."
  [[ -n "$PUBLIC_ORIGIN" ]] || PUBLIC_ORIGIN="$(admin_env_value "$ADMIN_ENV_FILE" ADMIN_PUBLIC_ORIGIN)"
  [[ -n "$PUBLIC_ORIGIN" ]] || admin_network_prompt PUBLIC_ORIGIN 'URL privada HTTPS del panel'
  local host
  host="$(python3 - "$PUBLIC_ORIGIN" <<'PY'
import re,sys,urllib.parse
u=urllib.parse.urlsplit(sys.argv[1])
if u.scheme!='https' or not u.hostname or u.username or u.password or u.port not in (None,443) or u.path not in ('','/') or u.query or u.fragment or not re.fullmatch(r'[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?',u.hostname):
    raise SystemExit('Origen privado inválido: usa https://nombre sin rutas ni credenciales.')
print(u.hostname)
PY
)" || admin_fail "Origen privado inválido."
  [[ -z "$SERVER_NAME" || "$SERVER_NAME" == "$host" ]] || admin_fail "--server-name debe coincidir con --public-origin."
  SERVER_NAME="$host"
  PUBLIC_ORIGIN="https://$host"
  [[ -n "$ALLOWED_CIDRS" ]] || ALLOWED_CIDRS="$(admin_env_value "$ADMIN_ENV_FILE" ADMIN_ALLOWED_CIDRS)"
  [[ -n "$ALLOWED_CIDRS" ]] || admin_network_prompt ALLOWED_CIDRS 'Redes VPN autorizadas (CIDR separadas por comas)'
  local settings="$ADMIN_ETC_DIR/network-settings.json"
  if [[ -f "$settings" ]]; then
    [[ -n "$LISTEN_ARGS" ]] || LISTEN_ARGS="$(python3 -c 'import json,sys;print(" ".join(json.load(open(sys.argv[1]))["listen"]))' "$settings")"
    [[ -n "$TLS_CERT" ]] || TLS_CERT="$(admin_json_field "$settings" tlsCert)"
    [[ -n "$TLS_KEY" ]] || TLS_KEY="$(admin_json_field "$settings" tlsKey)"
  fi
  [[ -n "$LISTEN_ARGS" ]] || admin_network_prompt LISTEN_ARGS 'IP privada del servidor en la VPN'
  if [[ "$CREATE_LOCAL_CERT" != true && -z "$TLS_CERT$TLS_KEY" && -t 0 ]]; then
    local certificate_choice
    read -r -p 'Certificado HTTPS: escribe LOCAL para crear uno privado, o la ruta de un certificado existente: ' certificate_choice
    if [[ "$certificate_choice" == LOCAL ]]; then CREATE_LOCAL_CERT=true
    else TLS_CERT="$certificate_choice"; fi
  fi
  if [[ "$CREATE_LOCAL_CERT" == true ]]; then
    TLS_CERT="${TLS_CERT:-$ADMIN_ETC_DIR/tls/server.crt}"
    TLS_KEY="${TLS_KEY:-$ADMIN_ETC_DIR/tls/server.key}"
  else
    [[ -n "$TLS_CERT" ]] || admin_network_prompt TLS_CERT 'Ruta del certificado HTTPS (o usa --create-local-cert)'
    [[ -n "$TLS_KEY" ]] || admin_network_prompt TLS_KEY 'Ruta de la clave privada HTTPS'
  fi
  if [[ "$VPN_VALIDATED" != true ]]; then
    local approved=''
    admin_network_prompt approved '¿VPN probada y origen de clientes verificado sin NAT oculto? Escribe SI'
    [[ "$approved" == SI ]] || admin_fail "VPN pendiente: no se activa el acceso privado."
    VPN_VALIDATED=true
  fi
  local addresses
  addresses="$(ip -j address)" || admin_fail "No se pueden verificar las direcciones locales (requiere iproute2)."
  python3 - "$LISTEN_ARGS" "$ALLOWED_CIDRS" "$TLS_CERT" "$TLS_KEY" "$addresses" <<'PY' || admin_fail "Configuración privada inválida."
import ipaddress,json,re,sys
listen,cidrs,cert,key,interfaces=sys.argv[1:]
assigned={a['local'] for i in json.loads(interfaces) for a in i.get('addr_info',[]) if 'local' in a}
for address in listen.split():
    ip=ipaddress.ip_address(address)
    if ip.is_global or ip.is_unspecified or str(ip) not in assigned:
        raise SystemExit(f'{address}: debe ser una IP privada asignada al servidor.')
for value in cidrs.replace(',',' ').split():
    network=ipaddress.ip_network(value,strict=True)
    if network.is_global or network.prefixlen==0:
        raise SystemExit(f'{value}: no se autoriza una red pública o universal.')
if not cidrs.strip(): raise SystemExit('Sin redes autorizadas.')
for path in (cert,key):
    if not re.fullmatch(r'/[A-Za-z0-9_./-]+',path):
        raise SystemExit('Usa rutas absolutas de certificado/clave sin espacios ni caracteres especiales.')
if cert==key: raise SystemExit('Certificado y clave deben ser archivos diferentes.')
PY
  ALLOWED_CIDRS="$(python3 -c 'import ipaddress,sys;print(",".join(dict.fromkeys(str(ipaddress.ip_network(v,strict=True)) for v in sys.argv[1].replace(","," ").split())))' "$ALLOWED_CIDRS")"
  if [[ -f "$TLS_CERT" && -f "$TLS_KEY" ]]; then
    admin_network_validate_tls
  elif [[ "$CREATE_LOCAL_CERT" != true || -e "$TLS_CERT" || -e "$TLS_KEY" || -L "$TLS_CERT" || -L "$TLS_KEY" ]]; then
    admin_fail "Faltan certificado/clave. No se sobrescriben archivos; usa un par válido o --create-local-cert."
  fi
}

admin_network_validate_tls() {
  openssl x509 -in "$TLS_CERT" -noout -checkhost "$SERVER_NAME" | grep -q 'does match' \
    || admin_fail "El certificado no identifica a $SERVER_NAME."
  openssl x509 -in "$TLS_CERT" -noout -checkend 0 >/dev/null || admin_fail "El certificado está vencido."
  local cert_public key_public
  cert_public="$(openssl x509 -in "$TLS_CERT" -pubkey -noout | openssl pkey -pubin -outform DER | openssl dgst -sha256)" || admin_fail "Certificado inválido."
  key_public="$(openssl pkey -in "$TLS_KEY" -passin pass: -pubout -outform DER | openssl dgst -sha256)" || admin_fail "Clave HTTPS inválida o cifrada sin soporte de arranque automático."
  [[ "$cert_public" == "$key_public" ]] || admin_fail "El certificado y la clave HTTPS no corresponden."
}

admin_network_create_cert() {
  [[ -f "$TLS_CERT" && -f "$TLS_KEY" ]] && return 0
  [[ "$CREATE_LOCAL_CERT" == true ]] || admin_fail "Falta el certificado HTTPS."
  (
    umask 077
    mkdir -p "$(dirname "$TLS_CERT")" "$(dirname "$TLS_KEY")"
    local temporary; temporary="$(mktemp -d "$WORK/tls.XXXXXX")"
    openssl req -x509 -newkey rsa:3072 -sha256 -nodes -days 365 \
      -keyout "$temporary/key" -out "$temporary/cert" -subj "/CN=$SERVER_NAME" \
      -addext "subjectAltName=DNS:$SERVER_NAME" -addext "basicConstraints=critical,CA:FALSE" \
      -addext "extendedKeyUsage=serverAuth" >/dev/null 2>&1
    # No se reemplaza ninguna identidad TLS existente, ni siquiera parcialmente.
    [[ ! -e "$TLS_CERT" && ! -e "$TLS_KEY" && ! -L "$TLS_CERT" && ! -L "$TLS_KEY" ]] || exit 1
    install -m 0600 "$temporary/key" "$TLS_KEY"
    install -m 0644 "$temporary/cert" "$TLS_CERT"
  ) || admin_fail "No se pudo crear el certificado local; revisar rutas sin borrar claves existentes."
  echo "Certificado LOCAL creado: $TLS_CERT. Debes confiar en él en cada equipo cliente."
}

admin_network_save_settings() {
  python3 - "$ADMIN_ETC_DIR/network-settings.json" "$LISTEN_ARGS" "$TLS_CERT" "$TLS_KEY" "$SERVER_NAME" <<'PY'
import json,os,sys
path,listen,cert,key,host=sys.argv[1:]
with open(path+'.partial','w') as f: json.dump({'listen':listen.split(),'tlsCert':cert,'tlsKey':key,'serverName':host},f,indent=2)
os.chmod(path+'.partial',0o600);os.replace(path+'.partial',path)
PY
}

cmd_configure_network() {
  admin_require_root
  local current; current="$(admin_current_release)"; [[ -n "$current" ]] || admin_fail "Instala primero el API Admin."
  admin_network_options
  if [[ "$APPLY" != true ]]; then
    echo "Simulación: HTTPS para $SERVER_NAME en $LISTEN_ARGS; redes $ALLOWED_CIDRS. No se cambió nada."
    return 0
  fi
  admin_require_confirmation
  admin_network_create_cert
  admin_network_validate_tls
  OUT_DIR="$WORK/private-network"
  cmd_render_network
  NET_DIR="$OUT_DIR"
  cmd_check_network || admin_fail "Acceso privado no aplicado: corrige el diagnóstico y repite configure-network."
  cp -p "$ADMIN_ENV_FILE" "$WORK/admin.env.before-network"
  network_env bash "$SCRIPT_DIR/apply-admin-network.sh" "$NET_DIR" --apply > "$WORK/network-apply.log" 2>&1 \
    || { cat "$WORK/network-apply.log"; admin_fail "Acceso privado no completado. El aplicador informa el respaldo y la recuperación."; }
  cat "$WORK/network-apply.log"
  local backup; backup="$(sed -n 's/^NETWORK_BACKUP=//p' "$WORK/network-apply.log" | tail -1)"
  [[ -n "$backup" ]] || admin_fail "Falta el recibo del respaldo de red; revisar antes de continuar."
  if env_set "$ADMIN_ENV_FILE" ADMIN_PUBLIC_ORIGIN "$PUBLIC_ORIGIN" \
    && env_set "$ADMIN_ENV_FILE" ADMIN_ALLOWED_CIDRS "$ALLOWED_CIDRS" \
    && service restart && health 40 && admin_network_save_settings; then
    record network PASS "$(basename "$current")"
    echo "CONFIGURADO: https://$SERVER_NAME por VPN. Pendiente comprobar confianza TLS y acceso permitido/denegado desde clientes."
    openssl x509 -in "$TLS_CERT" -noout -fingerprint -sha256
  else
    cp -p "$WORK/admin.env.before-network" "$ADMIN_ENV_FILE"
    network_env bash "$SCRIPT_DIR/apply-admin-network.sh" --revert "$backup" \
      || admin_fail "Falló la recuperación de red; respaldo: $backup. Mantén Admin sin publicar."
    if ! service restart || ! health 40; then admin_fail "Entorno/red anteriores restaurados, pero el API sigue sin salud: revisar $ADMIN_UNIT."; fi
    record network ROLLED_BACK "$(basename "$current")"
    admin_fail "No se pudo completar la configuración privada: entorno y red anteriores restaurados."
  fi
}
