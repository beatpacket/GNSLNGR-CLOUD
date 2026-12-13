import fs from 'node:fs';
import type { ConnectionOptions } from 'node:tls';

export type PostgresSslMode = 'disable' | 'require' | 'verify-ca' | 'verify-full';

export interface PostgresSslConfigInput {
  mode: PostgresSslMode;
  caCert?: string;
  caFile?: string;
  allowSelfSigned?: boolean;
}

const VALID_SSL_MODES: readonly PostgresSslMode[] = [
  'disable',
  'require',
  'verify-ca',
  'verify-full',
];

export function parsePostgresSslMode(raw: string | undefined): PostgresSslMode {
  if (raw === undefined || raw.trim() === '') {
    return 'disable';
  }
  const normalized = raw.trim().toLowerCase();
  if ((VALID_SSL_MODES as readonly string[]).includes(normalized)) {
    return normalized as PostgresSslMode;
  }
  throw new Error(
    `Некорректное значение SQL_SSL_MODE="${raw}". Допустимые значения: ${VALID_SSL_MODES.join(', ')}.`,
  );
}

function loadCaCertificate(caCert?: string, caFile?: string): string | undefined {
  if (caCert && caCert.trim().length > 0) {
    return caCert.replace(/\\n/g, '\n');
  }
  if (caFile && caFile.trim().length > 0) {
    const filePath = caFile.trim();
    let content: string;
    try {
      content = fs.readFileSync(filePath, 'utf8');
    } catch (error) {
      throw new Error(
        `Не удалось прочитать файл сертификата SQL_SSL_CA_FILE ("${filePath}")`,
        { cause: error },
      );
    }
    if (!content.trim()) {
      throw new Error(`Файл сертификата SQL_SSL_CA_FILE ("${filePath}") пуст`);
    }
    return content;
  }
  return undefined;
}

/**
 * Builds node-postgres `ssl` option from structured env configuration.
 * - `disable` (default): keeps Cloud SQL Auth Proxy / local Unix socket working unchanged.
 * - `verify-full` (recommended for external PaaS PostgreSQL): strict CA + hostname verification.
 * - `verify-ca`: strict CA verification without hostname check.
 * - `require`: TLS enabled; keeps certificate verification enabled unless SQL_SSL_ALLOW_SELF_SIGNED=true is explicitly set.
 */
export function buildPostgresSslOption(
  input: PostgresSslConfigInput,
): false | ConnectionOptions {
  if (input.mode === 'disable') {
    return false;
  }

  const ca = loadCaCertificate(input.caCert, input.caFile);

  if (input.mode === 'verify-full') {
    return {
      rejectUnauthorized: true,
      ...(ca ? { ca } : {}),
    };
  }

  if (input.mode === 'verify-ca') {
    return {
      rejectUnauthorized: true,
      ...(ca ? { ca } : {}),
      checkServerIdentity: () => undefined,
    };
  }

  // mode === 'require'
  return {
    rejectUnauthorized: input.allowSelfSigned ? false : true,
    ...(ca ? { ca } : {}),
  };
}
