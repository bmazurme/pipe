#!/usr/bin/env python3
"""REG.API 2 client for the one DNS zone this project owns (CLOUD-FIRST-PLAN §5.5), and a reader of what the zone's own name servers answer.

Python 3 standard library plus `curl` (client certificate, an HTTP(S)/SOCKS proxy through ALL_PROXY, and the credentials never in argv).
Use it through regru.sh, which loads the settings; this file is the logic.

  nop                          is the account reachable from here (REG.API is bound to the home address — run it from there or through a tunnel)
  records [TYPE]               the zone's records:  TYPE <TAB> NAME <TAB> CONTENT   (NAME is relative to the zone, «@» is the apex)
  soa                          the zone's TTL and minimum TTL (REG.RU keeps ONE TTL for the whole zone, in the SOA)
  set-a NAME IP                make NAME's A record exactly IP (adds the new one first, removes the others — never a moment with none)
  set-txt NAME TEXT            the same for TXT
  add-txt NAME TEXT            add one TXT record (ACME challenges: several may exist)      remove-txt NAME TEXT   remove that one only
  remove-a NAME IP             remove that A record only (cleaning up the rehearsal names)
  backup FILE                  save the zone's records (JSON, mode 600) — flip.sh does this before it changes anything
  relname FQDN                 the zone-relative name of a host («api.bridge.ntlstl.dev» → «api.bridge»)
  query NAME TYPE [SERVER..]   ask the zone's name servers directly (default ns1.reg.ru, ns2.reg.ru), one line per answer: SERVER <TAB> VALUE
  wait NAME TYPE VALUE [SECS]  poll the name servers until EVERY one answers VALUE for NAME (default 120 s); exit 0 seen, 1 not seen in time

Settings (environment): REGRU_USER, REGRU_PASS (the legacy file uses PASS: regru.sh maps it), REGRU_CERT + REGRU_KEY (the client certificate, optional),
REGRU_DOMAIN (ntlstl.dev), REGRU_BASE (https://api.reg.ru/api/regru2/), REGRU_NS (ns1.reg.ru ns2.reg.ru), REGRU_DNS_PORT (53).
Exit codes: 0 done / nothing to do, 1 failed (the reason is on stderr; a password is never in it), 2 wrong usage.
"""
import json
import os
import random
import socket
import struct
import subprocess
import sys
import time

DOMAIN = os.environ.get('REGRU_DOMAIN', 'ntlstl.dev')
BASE = os.environ.get('REGRU_BASE', 'https://api.reg.ru/api/regru2/').rstrip('/') + '/'
NS = os.environ.get('REGRU_NS', 'ns1.reg.ru ns2.reg.ru').split()
DNS_PORT = int(os.environ.get('REGRU_DNS_PORT', '53'))


class RegError(Exception):
    pass


def die(message, code=1):
    print(message, file=sys.stderr)
    sys.exit(code)


# ---------------------------------------------------------------- REG.API

def curl_quote(value):
    return '"' + value.replace('\\', '\\\\').replace('"', '\\"').replace('\n', '\\n') + '"'


def call(action, payload=None):
    """POST BASE/<action> with the account and the JSON payload; returns the parsed answer or raises RegError."""
    user, password = os.environ.get('REGRU_USER', ''), os.environ.get('REGRU_PASS', '')
    if not user or not password:
        raise RegError('REGRU_USER / REGRU_PASS are not set')
    fields = {'username': user, 'password': password, 'input_format': 'json', 'output_format': 'json'}
    if payload is not None:
        fields['input_data'] = json.dumps(payload, separators=(',', ':'))
    # The credentials and the payload go to curl as a config on stdin, never in argv (any local user could read it with ps).
    config = ''.join('data-urlencode = %s\n' % curl_quote('%s=%s' % kv) for kv in fields.items())
    args = ['curl', '-sS', '-K', '-', '--max-time', '30', '-X', 'POST']
    cert, key = os.environ.get('REGRU_CERT'), os.environ.get('REGRU_KEY')
    if cert:
        args += ['--cert', cert] + (['--key', key] if key else [])
    args.append(BASE + action)
    try:
        done = subprocess.run(args, input=config, stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True, timeout=45)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise RegError('could not run curl: %s' % e)
    if done.returncode != 0:
        raise RegError('REG.API request failed (curl exit %d): %s' % (done.returncode, done.stderr.strip()[:200]))
    try:
        answer = json.loads(done.stdout)
    except ValueError:
        raise RegError('REG.API answered something that is not JSON: %s' % done.stdout[:120].replace('\n', ' '))
    if answer.get('result') != 'success':
        raise RegError('REG.API %s: %s: %s' % (action, answer.get('error_code', '?'), answer.get('error_text', '')))
    for dom in (answer.get('answer') or {}).get('domains', []):
        if dom.get('result') != 'success':
            raise RegError('REG.API %s for %s: %s: %s' % (action, dom.get('dname', DOMAIN), dom.get('error_code', '?'), dom.get('error_text', '')))
    return answer


def domains():
    return [{'dname': DOMAIN}]


def zone():
    """The zone's record list and SOA, as REG.API returns them."""
    answer = call('zone/get_resource_records', {'domains': domains()})
    doms = (answer.get('answer') or {}).get('domains') or []
    if not doms:
        raise RegError('REG.API returned no domain for %s' % DOMAIN)
    return doms[0]


def records(rectype=None):
    out = []
    for rr in zone().get('rrs', []):
        if rr.get('state', 'A') != 'A':
            continue
        if rectype and rr.get('rectype') != rectype:
            continue
        out.append((rr['rectype'], rr.get('subname') or '@', rr.get('content', '')))
    return out


def contents(rectype, name):
    return [c for t, n, c in records(rectype) if n == name]


def txt_text(content):
    """REG.API shows a TXT's content as stored; strip one pair of surrounding quotes if it was returned quoted."""
    return content[1:-1] if len(content) >= 2 and content[0] == '"' and content[-1] == '"' else content


def add(rectype, name, value):
    if rectype == 'A':
        call('zone/add_alias', {'domains': domains(), 'subdomain': name, 'ipaddr': value, 'output_content_type': 'plain'})
    else:
        call('zone/add_txt', {'domains': domains(), 'subdomain': name, 'text': value, 'output_content_type': 'plain'})


def remove(rectype, name, value):
    call('zone/remove_record', {'domains': domains(), 'subdomain': name, 'record_type': rectype, 'content': value, 'output_content_type': 'plain'})


def replace(rectype, name, value):
    """Make the record set (rectype, name) exactly [value]: add first, remove the others after, then read it back."""
    norm = txt_text if rectype == 'TXT' else (lambda c: c)
    raw = contents(rectype, name)            # as REG.API stores them: this is what remove_record has to be given
    before = [norm(c) for c in raw]
    if before == [value]:
        print('%s %s: already %s' % (rectype, name, value))
        return
    if value not in before:
        add(rectype, name, value)
    for stored, shown in zip(raw, before):
        if shown != value:
            remove(rectype, name, stored)
    after = [norm(c) for c in contents(rectype, name)]
    if after != [value]:
        raise RegError('%s %s is %s after the change, not [%s]' % (rectype, name, after, value))
    print('%s %s: %s -> %s' % (rectype, name, ','.join(before) or '(none)', value))


def relname(fqdn):
    fqdn = fqdn.strip().rstrip('.').lower()
    if fqdn.startswith('*.'):
        fqdn = fqdn[2:]
    if fqdn == DOMAIN:
        return '@'
    if not fqdn.endswith('.' + DOMAIN):
        raise RegError('%s is not in the zone %s' % (fqdn, DOMAIN))
    return fqdn[:-(len(DOMAIN) + 1)]


# ---------------------------------------------------------------- the zone's own name servers (no resolver, no cache)

def qname(name):
    out = b''
    for label in name.rstrip('.').split('.'):
        out += bytes([len(label)]) + label.encode('ascii')
    return out + b'\0'


def read_name(msg, pos):
    """The offset after a (possibly compressed) name starting at pos."""
    while True:
        length = msg[pos]
        if length == 0:
            return pos + 1
        if length & 0xC0 == 0xC0:
            return pos + 2
        pos += 1 + length


def parse_answers(msg, want):
    flags = struct.unpack('!H', msg[2:4])[0]
    rcode = flags & 0x000F
    if rcode == 3:   # NXDOMAIN: the name does not exist (yet) — an answer, with nothing in it
        return [], False
    if rcode:
        raise RegError('the name server answered with rcode %d' % rcode)
    qd, an = struct.unpack('!HH', msg[4:8])
    pos = 12
    for _ in range(qd):
        pos = read_name(msg, pos) + 4
    values = []
    for _ in range(an):
        pos = read_name(msg, pos)
        rtype, _cls, _ttl, rdlen = struct.unpack('!HHIH', msg[pos:pos + 10])
        pos += 10
        rdata = msg[pos:pos + rdlen]
        pos += rdlen
        if rtype != want:
            continue
        if rtype == 1:
            values.append('.'.join(str(b) for b in rdata))
        elif rtype == 16:
            text, i = b'', 0
            while i < len(rdata):
                n = rdata[i]
                text += rdata[i + 1:i + 1 + n]
                i += 1 + n
            values.append(text.decode('utf-8', 'replace'))
    return values, bool(flags & 0x0200)


def ask(server, name, rtype, timeout=4.0):
    code = {'A': 1, 'TXT': 16}[rtype]
    ident = random.randrange(65536)
    packet = struct.pack('!HHHHHH', ident, 0x0000, 1, 0, 0, 0) + qname(name) + struct.pack('!HH', code, 1)  # RD = 0: ask, do not recurse
    addr = socket.gethostbyname(server)
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.settimeout(timeout)
    try:
        s.sendto(packet, (addr, DNS_PORT))
        data, _ = s.recvfrom(4096)
    finally:
        s.close()
    values, truncated = parse_answers(data, code)
    if truncated:   # too long for UDP: ask again over TCP
        t = socket.create_connection((addr, DNS_PORT), timeout=timeout)
        try:
            t.sendall(struct.pack('!H', len(packet)) + packet)
            head = t.recv(2)
            need = struct.unpack('!H', head)[0]
            buf = b''
            while len(buf) < need:
                chunk = t.recv(need - len(buf))
                if not chunk:
                    break
                buf += chunk
        finally:
            t.close()
        values, _ = parse_answers(buf, code)
    return values


def query(name, rtype, servers):
    rows = []
    for server in servers:
        try:
            for v in sorted(ask(server, name, rtype)):
                rows.append((server, v))
        except (OSError, RegError, struct.error, IndexError) as e:
            raise RegError('%s did not answer for %s %s: %s' % (server, rtype, name, e))
    return rows


def wait_for(name, rtype, value, seconds):
    deadline = time.time() + seconds
    seen = {}
    while True:
        for server in NS:
            try:
                seen[server] = ask(server, name, rtype)
            except (OSError, RegError, struct.error, IndexError):
                seen[server] = None
        if all(v is not None and value in v for v in seen.values()):
            return True, seen
        if time.time() >= deadline:
            return False, seen
        time.sleep(2)


# ---------------------------------------------------------------- commands

def need(args, count, usage):
    if len(args) != count:
        die('usage: regru.sh ' + usage, 2)


def main(argv):
    if not argv:
        die(__doc__, 2)
    cmd, args = argv[0], argv[1:]
    if cmd == 'nop':
        need(args, 0, 'nop')
        call('nop')
        print('REG.API accepts the account')
    elif cmd == 'records':
        if len(args) > 1:
            die('usage: regru.sh records [TYPE]', 2)
        for t, n, c in records(args[0] if args else None):
            print('%s\t%s\t%s' % (t, n, c))
    elif cmd == 'soa':
        need(args, 0, 'soa')
        soa = zone().get('soa') or {}
        print('ttl=%s minimum_ttl=%s' % (soa.get('ttl', '?'), soa.get('minimum_ttl', '?')))
    elif cmd == 'set-a':
        need(args, 2, 'set-a NAME IP')
        replace('A', args[0], args[1])
    elif cmd == 'set-txt':
        need(args, 2, 'set-txt NAME TEXT')
        replace('TXT', args[0], args[1])
    elif cmd == 'add-txt':
        need(args, 2, 'add-txt NAME TEXT')
        if args[1] in [txt_text(c) for c in contents('TXT', args[0])]:
            print('TXT %s: already there' % args[0])
        else:
            add('TXT', args[0], args[1])
            print('TXT %s: added' % args[0])
    elif cmd == 'remove-txt':
        need(args, 2, 'remove-txt NAME TEXT')
        stored = [c for c in contents('TXT', args[0]) if txt_text(c) == args[1]]
        if not stored:
            print('TXT %s: not there' % args[0])
        for c in stored:
            remove('TXT', args[0], c)
            print('TXT %s: removed' % args[0])
    elif cmd == 'remove-a':
        need(args, 2, 'remove-a NAME IP')
        if args[1] in contents('A', args[0]):
            remove('A', args[0], args[1])
            print('A %s: removed %s' % (args[0], args[1]))
        else:
            print('A %s: %s is not there' % (args[0], args[1]))
    elif cmd == 'backup':
        need(args, 1, 'backup FILE')
        doc = zone()
        old_umask = os.umask(0o077)
        try:
            with open(args[0], 'w') as f:
                json.dump(doc, f, indent=1)
        finally:
            os.umask(old_umask)
        print('zone saved to %s (%d records)' % (args[0], len(doc.get('rrs', []))))
    elif cmd == 'relname':
        need(args, 1, 'relname FQDN')
        print(relname(args[0]))
    elif cmd == 'query':
        if len(args) < 2 or args[1] not in ('A', 'TXT'):
            die('usage: regru.sh query NAME A|TXT [SERVER..]', 2)
        for server, value in query(args[0], args[1], args[2:] or NS):
            print('%s\t%s' % (server, value))
    elif cmd == 'wait':
        if len(args) not in (3, 4) or args[1] not in ('A', 'TXT'):
            die('usage: regru.sh wait NAME A|TXT VALUE [SECONDS]', 2)
        ok, seen = wait_for(args[0], args[1], args[2], int(args[3]) if len(args) == 4 else 120)
        for server, v in seen.items():
            print('%s\t%s' % (server, 'no answer' if v is None else (','.join(v) or '(empty)')))
        sys.exit(0 if ok else 1)
    else:
        die('unknown command %s\n\n%s' % (cmd, __doc__), 2)


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except RegError as e:
        die(str(e))
