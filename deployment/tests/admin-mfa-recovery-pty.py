#!/usr/bin/env python3
"""Prueba interactiva con datos sintéticos y PostgreSQL desechable; no imprime secretos."""
import base64
import hashlib
import hmac
import json
import os
import pty
import re
import select
import struct
import subprocess
import sys
import termios
import time

if os.environ.get('APP_TEST_DISPOSABLE_DATABASE') != '1':
    raise SystemExit('Solo permitido en el entorno desechable de pruebas.')
data = json.load(sys.stdin)
master, slave = pty.openpty()
settings = termios.tcgetattr(slave)
settings[3] &= ~termios.ECHO
termios.tcsetattr(slave, termios.TCSANOW, settings)
child = subprocess.Popen([sys.argv[1], '--import', 'tsx', 'src/admin/cli.ts', 'recover-mfa',
                          '--email', data['email'], '--confirm-email', data['email']],
                         cwd=sys.argv[2], stdin=slave, stdout=slave, stderr=slave)
os.close(slave)
output = ''
stage = 0
deadline = time.monotonic() + 20
try:
    while time.monotonic() < deadline:
        if select.select([master], [], [], 0.1)[0]:
            try:
                chunk = os.read(master, 8192)
            except OSError:
                break
            if not chunk:
                break
            output += chunk.decode(errors='replace')
        if stage == 0 and 'Contraseña ACTUAL' in output:
            os.write(master, (data['password'] + '\n').encode())
            stage = 1
        if stage == 1 and 'Motivo de recuperación' in output:
            os.write(master, b'Ensayo interactivo sintetico de recuperacion\n')
            stage = 2
        if stage == 2 and 'Código de 6 dígitos del NUEVO factor' in output:
            secret = re.search(r'[?&]secret=([A-Z2-7]+)', output)
            if not secret:
                raise RuntimeError('No se recibió la inscripción del factor sintético.')
            counter = struct.pack('>Q', int(time.time()) // 30)
            digest = hmac.new(base64.b32decode(secret[1]), counter, hashlib.sha1).digest()
            offset = digest[-1] & 15
            code = (struct.unpack('>I', digest[offset:offset + 4])[0] & 0x7fffffff) % 1000000
            os.write(master, f'{code:06d}\n'.encode())
            stage = 3
        if child.poll() is not None:
            break
    child.wait(timeout=3)
    if child.returncode != 0 or stage != 3 or '"recovered":true' not in output:
        error = re.search(r'Error: ([^\r\n]+)', output)
        detail = error[1] if error else 'sin mensaje de error'
        raise RuntimeError(f'Recuperación sintética: etapa={stage}, salida={child.returncode}; {detail}')
    if data['password'] in output:
        raise RuntimeError('La contraseña sintética apareció en la salida.')
    print('PASS: recuperación CLI interactiva, entrada oculta y resultado sin secretos.')
finally:
    if child.poll() is None:
        child.kill()
        child.wait()
    os.close(master)
