#!/usr/bin/env python3
"""A stand-in for REG.API 2 and for the zone's authoritative name server, for test.sh. Nothing leaves the machine.

  fake_regru.py PORTS_FILE        listens on 127.0.0.1 on two random ports (HTTP for the API, UDP for DNS), writes "HTTP_PORT DNS_PORT" to PORTS_FILE
Settings (environment): FAKE_USER, FAKE_PASS (the account it accepts), FAKE_CTRL (a JSON file read on every call):
  {"fail": "zone/add_txt"}        that action answers an error      {"dns_lag": 2}   a change shows in DNS only 2 seconds after it was made
  {"dns_rcode": 2}                the name server answers SERVFAIL        {"ttl": "2m"}   the zone TTL the SOA shows (default 10m)
The API is strict on purpose: it accepts exactly the parameter names the real one takes (domains[{dname}], subdomain, ipaddr, text, record_type, content),
so a test that passes here has used the documented shapes. Every call is appended to FAKE_LOG as «action {payload}» (never the password).
"""
import json
import os
import struct
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from socketserver import UDPServer, BaseRequestHandler
from urllib.parse import parse_qs

DOMAIN = 'ntlstl.dev'
LOCK = threading.RLock()   # publish() is called while a handler holds it
ZONE = [
    {'rectype': 'A', 'subname': '@', 'content': '89.169.132.49'},
    {'rectype': 'A', 'subname': 'bridge', 'content': '89.207.218.46'},
    {'rectype': 'A', 'subname': 'api.bridge', 'content': '89.207.218.46'},
    {'rectype': 'NS', 'subname': '@', 'content': 'ns1.reg.ru.'},
    {'rectype': 'TXT', 'subname': 'notes', 'content': 'yandex-verification: e5993e0a3e41d3e9'},
]
VISIBLE = [dict(r) for r in ZONE]   # what the name server shows (lags behind ZONE)


def ctrl():
    try:
        return json.load(open(os.environ['FAKE_CTRL']))
    except (KeyError, OSError, ValueError):
        return {}


def publish():
    snapshot = [dict(r) for r in ZONE]
    def apply():
        with LOCK:
            VISIBLE[:] = snapshot
    lag = float(ctrl().get('dns_lag', 0))
    if lag <= 0:
        apply()
    else:
        threading.Timer(lag, apply).start()


def error(code, text='fake'):
    return {'result': 'error', 'error_code': code, 'error_text': text}


def domain_error(code):
    return {'result': 'success', 'answer': {'domains': [{'dname': DOMAIN, 'result': 'error', 'error_code': code, 'error_text': 'fake'}]}}


class Api(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        form = {k: v[0] for k, v in parse_qs(self.rfile.read(int(self.headers.get('Content-Length', 0))).decode()).items()}
        action = self.path.split('/api/regru2/', 1)[-1]
        out = self.handle_action(action, form)
        body = json.dumps(out).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def handle_action(self, action, form):
        if form.get('username') != os.environ.get('FAKE_USER') or form.get('password') != os.environ.get('FAKE_PASS'):
            return error('PASSWORD_AUTH_FAILED', 'bad account')
        if form.get('input_format', 'json') != 'json':
            return error('BAD_INPUT_FORMAT')
        data = json.loads(form['input_data']) if 'input_data' in form else {}
        with open(os.environ.get('FAKE_LOG', os.devnull), 'a') as f:
            f.write('%s %s\n' % (action, json.dumps(data, sort_keys=True)))
        if ctrl().get('fail') == action:
            return error('INJECTED_FAILURE', action)
        if action == 'nop':
            return {'result': 'success'}
        if data.get('domains') != [{'dname': DOMAIN}]:
            return error('DOMAIN_NOT_FOUND')
        with LOCK:
            if action == 'zone/get_resource_records':
                rrs = [{'content': r['content'], 'prio': 0, 'rectype': r['rectype'], 'state': 'A', 'subname': r['subname']} for r in ZONE]
                return {'result': 'success', 'answer': {'domains': [{'dname': DOMAIN, 'result': 'success', 'rrs': rrs, 'soa': {'minimum_ttl': '3h', 'ttl': ctrl().get('ttl', '10m')}, 'service_id': '1', 'servtype': 'domain'}]}}
            if action == 'zone/add_alias':
                need = {'subdomain', 'ipaddr'}
                if not need <= set(data) or not set(data) <= need | {'domains', 'output_content_type'}:
                    return error('NO_SUCH_PARAM', 'add_alias takes domains, subdomain, ipaddr')
                rec = {'rectype': 'A', 'subname': data['subdomain'], 'content': data['ipaddr']}
            elif action == 'zone/add_txt':
                need = {'subdomain', 'text'}
                if not need <= set(data) or not set(data) <= need | {'domains', 'output_content_type'}:
                    return error('NO_SUCH_PARAM', 'add_txt takes domains, subdomain, text')
                rec = {'rectype': 'TXT', 'subname': data['subdomain'], 'content': data['text']}
            elif action == 'zone/remove_record':
                need = {'subdomain', 'record_type', 'content'}
                if not need <= set(data) or not set(data) <= need | {'domains', 'output_content_type'}:
                    return error('NO_SUCH_PARAM', 'remove_record takes domains, subdomain, record_type, content')
                hit = [r for r in ZONE if (r['rectype'], r['subname'], r['content']) == (data['record_type'], data['subdomain'], data['content'])]
                if not hit:
                    return domain_error('RECORD_NOT_FOUND')
                ZONE.remove(hit[0])
                publish()
                return {'result': 'success', 'answer': {'domains': [{'dname': DOMAIN, 'result': 'success'}]}}
            else:
                return error('NO_SUCH_ACTION', action)
            if any((r['rectype'], r['subname'], r['content']) == (rec['rectype'], rec['subname'], rec['content']) for r in ZONE):
                return domain_error('RECORD_ALREADY_EXISTS')
            ZONE.append(rec)
            publish()
            return {'result': 'success', 'answer': {'domains': [{'dname': DOMAIN, 'result': 'success'}]}}


def qname_of(msg):
    labels, pos = [], 12
    while msg[pos]:
        n = msg[pos]
        labels.append(msg[pos + 1:pos + 1 + n].decode())
        pos += 1 + n
    return '.'.join(labels).lower(), pos + 1


class Dns(BaseRequestHandler):
    def handle(self):
        msg, sock = self.request
        ident = msg[:2]
        name, end = qname_of(msg)
        qtype = struct.unpack('!H', msg[end:end + 2])[0]
        question = msg[12:end + 4]
        rcode = int(ctrl().get('dns_rcode', 0))
        if rcode:
            sock.sendto(ident + struct.pack('!HHHHH', 0x8400 | rcode, 1, 0, 0, 0) + question, self.client_address)
            return
        with LOCK:
            view = [dict(r) for r in VISIBLE]
        sub = '@' if name == DOMAIN else (name[:-len(DOMAIN) - 1] if name.endswith('.' + DOMAIN) else None)
        if sub is None or not any(r['subname'] == sub for r in view):
            sock.sendto(ident + struct.pack('!HHHHH', 0x8403, 1, 0, 0, 0) + question, self.client_address)
            return
        want = {1: 'A', 16: 'TXT'}.get(qtype)
        answers = b''
        count = 0
        for r in view:
            if r['subname'] != sub or r['rectype'] != want:
                continue
            if want == 'A':
                rdata = bytes(int(x) for x in r['content'].split('.'))
            else:
                text = r['content'].encode()
                rdata = b''.join(bytes([len(text[i:i + 255])]) + text[i:i + 255] for i in range(0, len(text), 255))
            answers += b'\xc0\x0c' + struct.pack('!HHIH', qtype, 1, 60, len(rdata)) + rdata
            count += 1
        sock.sendto(ident + struct.pack('!HHHHH', 0x8400, 1, count, 0, 0) + question + answers, self.client_address)


def main():
    http = HTTPServer(('127.0.0.1', 0), Api)
    dns = UDPServer(('127.0.0.1', 0), Dns)
    threading.Thread(target=http.serve_forever, daemon=True).start()
    threading.Thread(target=dns.serve_forever, daemon=True).start()
    with open(sys.argv[1], 'w') as f:
        f.write('%d %d\n' % (http.server_address[1], dns.server_address[1]))
    while True:
        time.sleep(60)


if __name__ == '__main__':
    main()
