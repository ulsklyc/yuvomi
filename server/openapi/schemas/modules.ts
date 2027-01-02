/**
 * Module: OpenAPI component schemas - modules (strand 4S, S2)
 * Purpose: the request and response schemas of this module, composed into
 *          the document by server/openapi/schemas.js. Moved unchanged from
 *          there; the document order is the order of this object.
 */

export const modulesSchemas = {
  ExtensionModuleWidget: {
    type: 'object',
    description: 'Dashboard widget declared in a third-party module manifest.',
    properties: {
      id: { type: 'string', description: 'Namespaced widget id `<module-id>:<widget-id>`.' },
      shortId: { type: 'string' },
      entry: { type: 'string', description: 'Protected asset URL for the widget JavaScript entry.' },
      label: { type: 'string' },
      labelKey: { type: 'string', description: 'Short i18n key resolved under extensions.{moduleId}.* (from locales/{locale}.json).' },
      icon: { type: 'string' },
      defaultSize: { type: 'string' },
      defaultVisible: { type: 'boolean' },
      optionsSchema: {
        type: ['object', 'null'],
        additionalProperties: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['boolean', 'number', 'string', 'array'] },
            title: { type: 'string' },
            titleKey: { type: 'string', description: 'Short i18n key under extensions.{moduleId}.*' },
            format: { type: 'string' },
            enum: { type: 'array', items: { type: 'string' } },
            default: {},
          },
          required: ['type', 'title'],
        },
      },
      moduleKey: { type: 'string', description: 'Permission module key, typically `ext:<module-id>`.' },
    },
    required: ['id', 'shortId', 'entry', 'label', 'icon', 'defaultSize', 'defaultVisible', 'moduleKey'],
  },
  ExtensionModuleCapabilities: {
    type: ['object', 'null'],
    description: 'Normalized capabilities block from module.json (null when not declared or module errored).',
    properties: {
      permissionModuleKey: { type: 'string' },
      permissionModule: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          icon: { type: 'string' },
          labelKey: { type: 'string' },
        },
        required: ['label', 'icon'],
      },
      widgets: {
        type: 'array',
        items: { $ref: '#/components/schemas/ExtensionModuleWidget' },
      },
      apiPrefix: { type: 'string', description: 'Sidecar API prefix. Must be exactly `/api/extensions/<module-id>`.' },
      scopeKey: { type: 'string', description: 'API token scope module key, typically `ext:<module-id>`.' },
      storage: { type: 'boolean', description: 'The module declares `capabilities.storage` and has the settings storage under `/api/v1/extensions/<module-id>/storage`.' },
    },
  },
  ExtensionModule: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      name: { type: 'string' },
      version: { type: 'string' },
      description: { type: 'string' },
      icon: { type: 'string' },
      accent: { type: 'string' },
      enabled: { type: 'boolean' },
      status: { type: 'string', enum: ['enabled', 'disabled', 'error'] },
      error: { type: ['string', 'null'] },
      route: {
        type: ['object', 'null'],
        properties: {
          path: { type: 'string' },
          entry: { type: 'string' },
          style: { type: ['string', 'null'] },
        },
      },
      settings: {
        type: ['object', 'null'],
        description: 'Optional settings sheet. sections controls visibility only; the module API enforces authorization.',
        required: ['entry', 'sections'],
        properties: {
          entry: { type: 'string', description: 'Protected module asset URL for the settings JavaScript entry.' },
          sections: {
            type: 'array', minItems: 1, maxItems: 2, uniqueItems: true,
            items: { type: 'string', enum: ['mine', 'household'] },
            description: 'mine is visible to members; household only to administrators. No default.',
          },
          labelKey: { type: ['string', 'null'] },
        },
      },
      menu: {
        type: 'object',
        properties: {
          show: { type: 'boolean' },
          label: { type: 'string' },
          labelKey: { type: 'string' },
          icon: { type: 'string' },
          order: { type: 'number' },
        },
      },
      i18n: {
        type: 'object',
        description: 'Locale metadata scanned from locales/*.json in the module folder.',
        properties: {
          defaultLocale: { type: 'string', description: 'Fallback locale when the UI language is not shipped (default en).' },
          availableLocales: { type: 'array', items: { type: 'string' }, description: 'Locale files present in the module.' },
          coreLocales: { type: 'array', items: { type: 'string' }, description: 'All locales supported by Yuvomi core.' },
        },
      },
      capabilities: { $ref: '#/components/schemas/ExtensionModuleCapabilities' },
      manifestVersion: { type: 'integer', description: 'Manifest format version the module is written for (absent on errored modules).' },
      entry: { type: 'string', description: 'Entry file relative to the module folder (absent on errored modules).' },
      style: { type: ['string', 'null'], description: 'Stylesheet relative to the module folder, or null.' },
      page: {
        type: 'object',
        description: 'Normalized page declaration (absent on errored modules).',
        properties: {
          composition: { type: 'string', enum: ['reading', 'data', 'dashboard', 'form', 'split', 'full'] },
          width: { type: 'string', enum: ['reading', 'content', 'wide'] },
          navigation: { type: 'string', enum: ['standard'] },
          responsive: { type: 'string', enum: ['standard'] },
        },
      },
      install: { $ref: '#/components/schemas/ExtensionModuleInstall' },
    },
    required: ['id', 'name', 'enabled', 'status'],
  },
  ExtensionModuleInstall: {
    type: ['object', 'null'],
    description: 'How the module was installed from Settings (read from `.yuvomi-install.json` in its folder) and whether an admin has approved it since. null when the folder was copied onto the server by hand. Only present in the admin listing (`GET /api/v1/modules?admin=1` by an admin) and in install responses.',
    properties: {
      source: { type: 'string', enum: ['zip', 'github'] },
      url: { type: ['string', 'null'], description: 'GitHub repository URL.' },
      ref: { type: ['string', 'null'], description: 'Branch, tag or commit that was downloaded.' },
      commit: { type: ['string', 'null'], pattern: '^[0-9a-f]{40}$', description: 'Commit SHA (40 lowercase hex characters) the GitHub archive was made from, read from the archive itself (GitHub writes it as the archive comment), so it names the code that was installed even when the branch or tag has moved since. null for a ZIP upload, for an install that did not record it, and when the archive carried none.' },
      previousCommit: { type: 'string', pattern: '^[0-9a-f]{40}$', description: 'Present only after a replace from the same GitHub repository: the commit an admin last switched on at this place, kept across replaces from the same repository, so the range begins at the last approved version. With `commit` it names the two versions GitHub compares directly (`https://github.com/<owner>/<repo>/compare/<previousCommit>..<commit>`), which Settings links to so the admin can review the changes before approving the module again. Absent after a fresh install, a ZIP upload on either side, a replace from another repository, when that start equals `commit`, and when no version at this place was ever switched on.' },
      path: { type: ['string', 'null'], description: 'Folder inside the archive the module came from.' },
      installedAt: { type: ['string', 'null'], format: 'date-time' },
      approved: { type: 'boolean', description: 'False after every install and replace; true once an admin enabled the module from a browser session. While false the module is disabled whatever the household switch says, so a restored or fresh database cannot turn on code nobody looked at. Stored in the module folder.' },
      installedByName: { type: ['string', 'null'], description: 'Display name of the admin who installed it, resolved from the user id in the record; null when that account no longer exists. Only in the admin listing.' },
    },
    required: ['source', 'approved'],
  },
  ModuleInstallInfoResponse: {
    type: 'object',
    properties: {
      data: {
        type: 'object',
        properties: {
          writable: { type: 'boolean', description: 'False when the modules folder is read-only; installs then answer 503.' },
          persistent: { type: ['boolean', 'null'], description: 'Best-effort guess whether the modules folder survives an update of the server. False when Yuvomi runs in a container and the folder is not on a volume or bind mount (installed modules would be lost with the next image update); null when it cannot be determined. The routes still answer when false; the Settings page then shows the manual way, like for a read-only folder.' },
          webInstall: { type: 'boolean', description: 'Whether the operator switched installing from Settings on (`MODULES_ALLOW_WEB_INSTALL=true`). False by default; the install and delete routes then answer 403 `module_web_install_disabled`.' },
          maxZipMb: { type: 'integer', description: 'Archive size limit in MB.' },
        },
        required: ['writable', 'persistent', 'webInstall', 'maxZipMb'],
      },
    },
    required: ['data'],
  },
  ModuleInstallGithubRequest: {
    type: 'object',
    // The route answered `bad_url` for a missing body, a body that is no
    // object and a missing or non-text `url` before (#2810); it still does.
    'x-reason': { type: 'bad_url', required: 'bad_url' },
    properties: {
      url: { type: 'string', maxLength: 2000, 'x-reason': 'bad_url', description: 'GitHub URL or `owner/repo`. An empty or malformed one answers 400 `bad_url` as well.' },
      ref: { type: 'string', maxLength: 200, description: 'Branch, tag or commit; overrides the ref from the URL.' },
      path: { type: 'string', maxLength: 500, description: 'Folder inside the repository that holds module.json. Overrides the folder of a tree URL; an empty string selects the repository root.' },
      overwrite: { type: 'boolean', description: 'Replace an installed module with the same id.' },
    },
    required: ['url'],
  },
  ModuleInstallResponse: {
    type: 'object',
    properties: {
      data: { $ref: '#/components/schemas/ExtensionModule' },
      replaced: { type: 'boolean', description: 'True when an installed module with the same id was replaced.' },
      skipped: { type: 'array', items: { type: 'string' }, description: 'Files in the module folder that were not copied (not a web asset type, or a dotfile).' },
    },
    description: 'The module is disabled either way, after a fresh install and after a replace: `data.install.approved` is false until an admin enables it from a browser session.',
    required: ['data', 'replaced', 'skipped'],
  },
  ModuleInstallError: {
    type: 'object',
    properties: {
      error: { type: 'string' },
      code: { type: 'integer' },
      reason: { type: 'string', description: 'Stable machine-readable reason.' },
      existing: {
        type: 'object',
        description: 'With `exists`: the installed module.',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          version: { type: 'string' },
          install: { $ref: '#/components/schemas/ExtensionModuleInstall' },
        },
      },
      incoming: {
        type: 'object',
        description: 'With `exists`: the module in the archive. A replace (retry with overwrite) always leaves the module disabled until it is approved again.',
        properties: { id: { type: 'string' }, name: { type: 'string' }, version: { type: 'string' } },
      },
      candidates: {
        type: 'array',
        description: 'With `multiple`: the modules found in the archive.',
        items: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            id: { type: ['string', 'null'] },
            name: { type: ['string', 'null'] },
            version: { type: ['string', 'null'] },
          },
          required: ['path'],
        },
      },
      resetAt: { type: 'string', format: 'date-time', description: 'With `rate_limited` from GitHub, when GitHub names a time: when to try again (from `retry-after` for its secondary limit, otherwise from `x-ratelimit-reset`). Left out when GitHub names none.' },
      fields: { $ref: '#/components/schemas/ApiError/properties/fields' },
    },
    required: ['error', 'code'],
  },
  ModulesListResponse: {
    type: 'object',
    properties: {
      data: { type: 'array', items: { $ref: '#/components/schemas/ExtensionModule' } },
    },
    required: ['data'],
  },
  ModuleEnableRequest: {
    type: 'object',
    properties: {
      enabled: { type: 'boolean' },
    },
    required: ['enabled'],
  },
  ModuleStorageWriteRequest: {
    type: 'object',
    properties: {
      value: { description: 'Any JSON value, at most 16 KB as JSON text in UTF-8.' },
    },
    required: ['value'],
  },
  ModuleStorageEntryResponse: {
    type: 'object',
    properties: {
      data: {
        type: 'object',
        properties: {
          key: { type: 'string' },
          value: { description: 'The stored JSON value.' },
          updated_at: { type: 'string', format: 'date-time' },
        },
        required: ['key', 'value', 'updated_at'],
      },
    },
    required: ['data'],
  },
};
