import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import type { components } from '../generated/openapi';
import type { ApiErrorBody, ErrorCode } from './errors';
import { LIMITS, QuoteRequest, QuoteResponse, RISK_BANDS, type FieldError, type RiskBand } from './quote';

type OpenApiSchemas = components['schemas'];

describe('OpenAPI 3.1 contract parity', () => {
  const specPath = resolve(process.cwd(), 'contracts/openapi.yaml');
  const spec = parseYaml(readFileSync(specPath, 'utf8')) as {
    openapi: string;
    paths: Record<string, Record<string, unknown>>;
    components: {
      schemas: Record<
        string,
        {
          enum?: string[];
          required?: string[];
          properties?: Record<string, { minimum?: number; maximum?: number; type?: string; $ref?: string }>;
        }
      >;
    };
  };

  it('declares OpenAPI 3.1.0 with all BFF and vendor endpoints', () => {
    expect(spec.openapi).toBe('3.1.0');
    expect(Object.keys(spec.paths)).toEqual(
      expect.arrayContaining(['/api/quotes', '/healthz', '/readyz', '/v1/commission-quotes']),
    );
  });

  it('keeps QuoteRequest Zod 4 schema and LIMITS in exact sync with OpenAPI', () => {
    const openapiReq = spec.components.schemas.QuoteRequest!;
    const openapiRisk = spec.components.schemas.RiskBand!;
    const zodJson = z.toJSONSchema(QuoteRequest) as {
      required?: string[];
      properties: Record<string, { minimum?: number; maximum?: number; enum?: string[] }>;
    };

    expect(openapiRisk.enum).toEqual([...RISK_BANDS]);
    expect(zodJson.properties.riskBand?.enum).toEqual(openapiRisk.enum);

    expect(openapiReq.required?.slice().sort()).toEqual(zodJson.required?.slice().sort());
    expect(openapiReq.properties?.loanAmount?.minimum).toBe(LIMITS.minAmount);
    expect(openapiReq.properties?.loanAmount?.maximum).toBe(LIMITS.maxAmount);
    expect(openapiReq.properties?.loanTermInMonths?.minimum).toBe(LIMITS.minTerm);
    expect(openapiReq.properties?.loanTermInMonths?.maximum).toBe(LIMITS.maxTerm);
    expect(zodJson.properties.loanAmount?.minimum).toBe(openapiReq.properties?.loanAmount?.minimum);
    expect(zodJson.properties.loanAmount?.maximum).toBe(openapiReq.properties?.loanAmount?.maximum);
    expect(zodJson.properties.loanTermInMonths?.minimum).toBe(openapiReq.properties?.loanTermInMonths?.minimum);
    expect(zodJson.properties.loanTermInMonths?.maximum).toBe(openapiReq.properties?.loanTermInMonths?.maximum);
  });

  it('keeps QuoteResponse Zod 4 schema in exact sync with OpenAPI', () => {
    const openapiRes = spec.components.schemas.QuoteResponse!;
    const zodJson = z.toJSONSchema(QuoteResponse) as {
      required?: string[];
      properties: Record<string, { minimum?: number }>;
    };

    expect(openapiRes.required?.slice().sort()).toEqual(zodJson.required?.slice().sort());
    expect(zodJson.properties.commissionRate?.minimum).toBe(openapiRes.properties?.commissionRate?.minimum);
    expect(zodJson.properties.totalCommission?.minimum).toBe(openapiRes.properties?.totalCommission?.minimum);
  });

  it('matches generated OpenAPI TypeScript types at compile time', () => {
    expectTypeOf<RiskBand>().toEqualTypeOf<OpenApiSchemas['RiskBand']>();
    expectTypeOf<QuoteRequest>().toEqualTypeOf<OpenApiSchemas['QuoteRequest']>();
    expectTypeOf<QuoteResponse>().toEqualTypeOf<OpenApiSchemas['QuoteResponse']>();
    expectTypeOf<ErrorCode>().toEqualTypeOf<OpenApiSchemas['ErrorCode']>();
    expectTypeOf<FieldError>().toEqualTypeOf<OpenApiSchemas['FieldError']>();
    expectTypeOf<ApiErrorBody>().toEqualTypeOf<OpenApiSchemas['ApiErrorBody']>();
  });
});
