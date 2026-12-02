#!/usr/bin/env python3
"""Recover a decrypted snapshot into a new local SQLite file and verify media.
No network, production identifiers, or raw records are emitted.
"""
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import sys


def verify(root):
    root = Path(root).resolve(strict=True)
    manifest = json.loads((root / 'manifest.json').read_text())
    sql_path = root / 'database.sql'
    database_path = root / 'database.sqlite'
    if database_path.exists() or sql_path.is_symlink() or sql_path.stat().st_size > 8 * 1024 * 1024:
        raise ValueError('UNSAFE_LOCAL_TARGET')
    required = {'d1_migrations', 'household_members', 'media_assets',
                'notification_inbox', 'household_approval_requests'}
    allowed_pragmas = {'foreign_keys', 'defer_foreign_keys', 'recursive_triggers', 'user_version'}

    def authorize(action, a, b, database, trigger):
        if action in (sqlite3.SQLITE_ATTACH, sqlite3.SQLITE_DETACH):
            return sqlite3.SQLITE_DENY
        if action == sqlite3.SQLITE_FUNCTION and str(b or a).lower() in ('load_extension', 'writefile', 'readfile'):
            return sqlite3.SQLITE_DENY
        if action == sqlite3.SQLITE_PRAGMA and str(a).lower() not in allowed_pragmas:
            return sqlite3.SQLITE_DENY
        return sqlite3.SQLITE_OK

    with sqlite3.connect(database_path) as db:
        db.enable_load_extension(False)
        db.set_authorizer(authorize)
        db.executescript(sql_path.read_text(encoding='utf-8'))
        db.commit()
        db.set_authorizer(None)
        db.execute('PRAGMA query_only=ON')
        if db.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
            raise ValueError('INTEGRITY_FAILED')
        if db.execute('PRAGMA foreign_key_check').fetchone() is not None:
            raise ValueError('FOREIGN_KEYS_FAILED')
        tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if not required.issubset(tables):
            raise ValueError('SCHEMA_MISSING')
        migrations = {r[0] for r in db.execute('SELECT name FROM d1_migrations')}
        if migrations != set(manifest['expected_migrations']):
            raise ValueError('MIGRATION_MISMATCH')
        objects = {o['key']: o for o in manifest['bucket']['objects']}
        for key, item in objects.items():
            name = hashlib.sha256(key.encode()).hexdigest() + '.bin'
            data = (root / 'objects' / name).read_bytes()
            if len(data) != item['bytes'] or hashlib.sha256(data).hexdigest() != item['sha256']:
                raise ValueError('MEDIA_HASH_MISMATCH')
        active = list(db.execute('SELECT storage_key, byte_size FROM media_assets WHERE deleted_at IS NULL'))
        if any(key not in objects or size != objects[key]['bytes'] for key, size in active):
            raise ValueError('ACTIVE_MEDIA_MISSING')
    os.chmod(database_path, 0o600)
    return {'ok': True, 'integrity': 'ok', 'foreign_key_violations': 0,
            'tracked_migrations': len(migrations), 'table_count': len(tables),
            'media_objects': len(objects), 'active_media_verified': len(active),
            'all_media_hashes_verified': True, 'historical_migrations_replayed': False}


if __name__ == '__main__':
    try:
        if len(sys.argv) != 2:
            raise ValueError('USAGE')
        print(json.dumps(verify(sys.argv[1])))
    except Exception:
        print('BACKUP_ISOLATED_VERIFICATION_FAILED', file=sys.stderr)
        sys.exit(1)
