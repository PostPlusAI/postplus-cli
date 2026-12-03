// GENERATED from apps/web/lib/server/postplus-cli/hosted-execution-manifest.ts
// and packages/vibe_marketing/public-skill-metadata.json execution bindings.
// Do not edit by hand. Run `pnpm hosted-execution-manifest:sync` to regenerate.

export const HOSTED_EXECUTION_MANIFEST_SCHEMA_VERSION =
  'hosted-execution-manifest/v1' as const;

// Internal byte-transfer budget, projected from the Google Cloud storage owner.
export const VIDEO_UPLOAD_TIMEOUT_MS = 300000 as const;

export const HOSTED_EXECUTION_MANIFESTS = {
  "media-generation": [
    {
      "skill": "media-generation",
      "mode": "cli-runner",
      "surface": "flags",
      "verb": "generate-image",
      "domain": "media",
      "capability": "media-generation",
      "endpointKeys": [
        "image-nano-banana-2-1-text",
        "image-nano-banana-2-1-edit",
        "image-gpt-image-2-text",
        "image-gpt-image-2-edit",
        "image-nano-banana-2-lite-text",
        "image-nano-banana-2-lite-edit",
        "image-nano-banana-2-text",
        "image-nano-banana-2-edit",
        "image-nano-banana-pro-text-1k",
        "image-nano-banana-pro-text-2k",
        "image-nano-banana-pro-text-4k",
        "image-nano-banana-pro-edit-1k",
        "image-nano-banana-pro-edit-2k",
        "image-nano-banana-pro-edit-4k",
        "image-seedream-v5-lite-text",
        "image-seedream-v5-lite-sequential",
        "image-seedream-v5-lite-edit",
        "image-seedream-v5-lite-edit-sequential",
        "image-higgsfield-soul-text"
      ],
      "effect": "spend",
      "endpoints": [
        {
          "endpointKey": "image-nano-banana-2-1-text",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "aspect_ratio",
              "class": "default",
              "flag": "--aspect-ratio",
              "type": "string",
              "enumValues": [
                "9:16",
                "16:9",
                "1:1",
                "4:5"
              ],
              "default": "1:1",
              "required": false
            },
            {
              "name": "resolution",
              "class": "default",
              "flag": "--resolution",
              "type": "string",
              "enumValues": [
                "1k",
                "2k",
                "4k"
              ],
              "canonicalize": "image-resolution-tier",
              "default": "1k",
              "required": false
            },
            {
              "name": "output_format",
              "class": "default",
              "flag": "--output-format",
              "type": "string",
              "enumValues": [
                "png",
                "jpeg"
              ],
              "canonicalize": "lowercase",
              "default": "png",
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        },
        {
          "endpointKey": "image-nano-banana-2-1-edit",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "images",
              "class": "intent",
              "flag": "--reference-image",
              "type": "media-url",
              "mediaKind": "image",
              "repeatable": true,
              "minItems": 1,
              "maxItems": 14,
              "required": true
            },
            {
              "name": "aspect_ratio",
              "class": "default",
              "flag": "--aspect-ratio",
              "type": "string",
              "enumValues": [
                "9:16",
                "16:9",
                "1:1",
                "4:5"
              ],
              "default": "1:1",
              "required": false
            },
            {
              "name": "resolution",
              "class": "default",
              "flag": "--resolution",
              "type": "string",
              "enumValues": [
                "1k",
                "2k",
                "4k"
              ],
              "canonicalize": "image-resolution-tier",
              "default": "1k",
              "required": false
            },
            {
              "name": "output_format",
              "class": "default",
              "flag": "--output-format",
              "type": "string",
              "enumValues": [
                "png",
                "jpeg"
              ],
              "canonicalize": "lowercase",
              "default": "png",
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        },
        {
          "endpointKey": "image-gpt-image-2-text",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "aspect_ratio",
              "class": "default",
              "flag": "--aspect-ratio",
              "type": "string",
              "enumValues": [
                "1:1",
                "9:16",
                "16:9",
                "4:5",
                "5:4",
                "3:4",
                "4:3",
                "2:3",
                "3:2"
              ],
              "default": "1:1",
              "required": false
            },
            {
              "name": "resolution",
              "class": "default",
              "flag": "--resolution",
              "type": "string",
              "enumValues": [
                "1k",
                "2k",
                "4k"
              ],
              "canonicalize": "image-resolution-tier",
              "default": "1k",
              "required": false
            },
            {
              "name": "quality",
              "class": "default",
              "flag": "--quality",
              "type": "string",
              "enumValues": [
                "low",
                "medium",
                "high"
              ],
              "canonicalize": "lowercase",
              "default": "medium",
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        },
        {
          "endpointKey": "image-gpt-image-2-edit",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "images",
              "class": "intent",
              "flag": "--reference-image",
              "type": "media-url",
              "mediaKind": "image",
              "repeatable": true,
              "required": true
            },
            {
              "name": "aspect_ratio",
              "class": "default",
              "flag": "--aspect-ratio",
              "type": "string",
              "enumValues": [
                "1:1",
                "9:16",
                "16:9",
                "4:5",
                "5:4",
                "3:4",
                "4:3",
                "2:3",
                "3:2"
              ],
              "default": "1:1",
              "required": false
            },
            {
              "name": "resolution",
              "class": "default",
              "flag": "--resolution",
              "type": "string",
              "enumValues": [
                "1k",
                "2k",
                "4k"
              ],
              "canonicalize": "image-resolution-tier",
              "default": "1k",
              "required": false
            },
            {
              "name": "quality",
              "class": "default",
              "flag": "--quality",
              "type": "string",
              "enumValues": [
                "low",
                "medium",
                "high"
              ],
              "canonicalize": "lowercase",
              "default": "medium",
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        },
        {
          "endpointKey": "image-nano-banana-2-lite-text",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "aspect_ratio",
              "class": "default",
              "flag": "--aspect-ratio",
              "type": "string",
              "enumValues": [
                "9:16",
                "16:9",
                "1:1",
                "4:5"
              ],
              "default": "1:1",
              "required": false
            },
            {
              "name": "resolution",
              "class": "default",
              "flag": "--resolution",
              "type": "string",
              "enumValues": [
                "1k"
              ],
              "canonicalize": "image-resolution-tier",
              "default": "1k",
              "required": false
            },
            {
              "name": "output_format",
              "class": "default",
              "flag": "--output-format",
              "type": "string",
              "enumValues": [
                "png",
                "jpeg"
              ],
              "canonicalize": "lowercase",
              "default": "png",
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        },
        {
          "endpointKey": "image-nano-banana-2-lite-edit",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "images",
              "class": "intent",
              "flag": "--reference-image",
              "type": "media-url",
              "mediaKind": "image",
              "repeatable": true,
              "minItems": 1,
              "maxItems": 14,
              "required": true
            },
            {
              "name": "aspect_ratio",
              "class": "default",
              "flag": "--aspect-ratio",
              "type": "string",
              "enumValues": [
                "9:16",
                "16:9",
                "1:1",
                "4:5"
              ],
              "default": "1:1",
              "required": false
            },
            {
              "name": "resolution",
              "class": "default",
              "flag": "--resolution",
              "type": "string",
              "enumValues": [
                "1k"
              ],
              "canonicalize": "image-resolution-tier",
              "default": "1k",
              "required": false
            },
            {
              "name": "output_format",
              "class": "default",
              "flag": "--output-format",
              "type": "string",
              "enumValues": [
                "png",
                "jpeg"
              ],
              "canonicalize": "lowercase",
              "default": "png",
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        },
        {
          "endpointKey": "image-nano-banana-2-text",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "aspect_ratio",
              "class": "default",
              "flag": "--aspect-ratio",
              "type": "string",
              "enumValues": [
                "9:16",
                "16:9",
                "1:1",
                "4:5"
              ],
              "default": "1:1",
              "required": false
            },
            {
              "name": "resolution",
              "class": "default",
              "flag": "--resolution",
              "type": "string",
              "enumValues": [
                "0.5k",
                "1k",
                "2k",
                "4k"
              ],
              "canonicalize": "image-resolution-tier",
              "default": "1k",
              "required": false
            },
            {
              "name": "output_format",
              "class": "default",
              "flag": "--output-format",
              "type": "string",
              "enumValues": [
                "png",
                "jpeg"
              ],
              "canonicalize": "lowercase",
              "default": "png",
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        },
        {
          "endpointKey": "image-nano-banana-2-edit",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "images",
              "class": "intent",
              "flag": "--reference-image",
              "type": "media-url",
              "mediaKind": "image",
              "repeatable": true,
              "minItems": 1,
              "maxItems": 14,
              "required": true
            },
            {
              "name": "aspect_ratio",
              "class": "default",
              "flag": "--aspect-ratio",
              "type": "string",
              "enumValues": [
                "9:16",
                "16:9",
                "1:1",
                "4:5"
              ],
              "default": "1:1",
              "required": false
            },
            {
              "name": "resolution",
              "class": "default",
              "flag": "--resolution",
              "type": "string",
              "enumValues": [
                "0.5k",
                "1k",
                "2k",
                "4k"
              ],
              "canonicalize": "image-resolution-tier",
              "default": "1k",
              "required": false
            },
            {
              "name": "output_format",
              "class": "default",
              "flag": "--output-format",
              "type": "string",
              "enumValues": [
                "png",
                "jpeg"
              ],
              "canonicalize": "lowercase",
              "default": "png",
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        },
        {
          "endpointKey": "image-nano-banana-pro-text-1k",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "aspect_ratio",
              "class": "default",
              "flag": "--aspect-ratio",
              "type": "string",
              "enumValues": [
                "9:16",
                "16:9",
                "1:1",
                "4:5"
              ],
              "default": "1:1",
              "required": false
            },
            {
              "name": "resolution",
              "class": "default",
              "flag": "--resolution",
              "type": "string",
              "enumValues": [
                "1k"
              ],
              "canonicalize": "image-resolution-tier",
              "default": "1k",
              "required": false
            },
            {
              "name": "output_format",
              "class": "default",
              "flag": "--output-format",
              "type": "string",
              "enumValues": [
                "png",
                "jpeg"
              ],
              "canonicalize": "lowercase",
              "default": "png",
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        },
        {
          "endpointKey": "image-nano-banana-pro-text-2k",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "aspect_ratio",
              "class": "default",
              "flag": "--aspect-ratio",
              "type": "string",
              "enumValues": [
                "9:16",
                "16:9",
                "1:1",
                "4:5"
              ],
              "default": "1:1",
              "required": false
            },
            {
              "name": "resolution",
              "class": "default",
              "flag": "--resolution",
              "type": "string",
              "enumValues": [
                "2k"
              ],
              "canonicalize": "image-resolution-tier",
              "default": "2k",
              "required": false
            },
            {
              "name": "output_format",
              "class": "default",
              "flag": "--output-format",
              "type": "string",
              "enumValues": [
                "png",
                "jpeg"
              ],
              "canonicalize": "lowercase",
              "default": "png",
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        },
        {
          "endpointKey": "image-nano-banana-pro-text-4k",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "aspect_ratio",
              "class": "default",
              "flag": "--aspect-ratio",
              "type": "string",
              "enumValues": [
                "9:16",
                "16:9",
                "1:1",
                "4:5"
              ],
              "default": "1:1",
              "required": false
            },
            {
              "name": "resolution",
              "class": "default",
              "flag": "--resolution",
              "type": "string",
              "enumValues": [
                "4k"
              ],
              "canonicalize": "image-resolution-tier",
              "default": "4k",
              "required": false
            },
            {
              "name": "output_format",
              "class": "default",
              "flag": "--output-format",
              "type": "string",
              "enumValues": [
                "png",
                "jpeg"
              ],
              "canonicalize": "lowercase",
              "default": "png",
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        },
        {
          "endpointKey": "image-nano-banana-pro-edit-1k",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "images",
              "class": "intent",
              "flag": "--reference-image",
              "type": "media-url",
              "mediaKind": "image",
              "repeatable": true,
              "required": true
            },
            {
              "name": "aspect_ratio",
              "class": "intent",
              "flag": "--aspect-ratio",
              "type": "string",
              "enumValues": [
                "9:16",
                "16:9",
                "4:5"
              ],
              "required": false
            },
            {
              "name": "resolution",
              "class": "default",
              "flag": "--resolution",
              "type": "string",
              "enumValues": [
                "1k"
              ],
              "canonicalize": "image-resolution-tier",
              "default": "1k",
              "required": false
            },
            {
              "name": "output_format",
              "class": "default",
              "flag": "--output-format",
              "type": "string",
              "enumValues": [
                "png",
                "jpeg"
              ],
              "canonicalize": "lowercase",
              "default": "png",
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        },
        {
          "endpointKey": "image-nano-banana-pro-edit-2k",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "images",
              "class": "intent",
              "flag": "--reference-image",
              "type": "media-url",
              "mediaKind": "image",
              "repeatable": true,
              "required": true
            },
            {
              "name": "aspect_ratio",
              "class": "intent",
              "flag": "--aspect-ratio",
              "type": "string",
              "enumValues": [
                "9:16",
                "16:9",
                "4:5"
              ],
              "required": false
            },
            {
              "name": "resolution",
              "class": "default",
              "flag": "--resolution",
              "type": "string",
              "enumValues": [
                "2k"
              ],
              "canonicalize": "image-resolution-tier",
              "default": "2k",
              "required": false
            },
            {
              "name": "output_format",
              "class": "default",
              "flag": "--output-format",
              "type": "string",
              "enumValues": [
                "png",
                "jpeg"
              ],
              "canonicalize": "lowercase",
              "default": "png",
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        },
        {
          "endpointKey": "image-nano-banana-pro-edit-4k",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "images",
              "class": "intent",
              "flag": "--reference-image",
              "type": "media-url",
              "mediaKind": "image",
              "repeatable": true,
              "required": true
            },
            {
              "name": "aspect_ratio",
              "class": "intent",
              "flag": "--aspect-ratio",
              "type": "string",
              "enumValues": [
                "9:16",
                "16:9",
                "4:5"
              ],
              "required": false
            },
            {
              "name": "resolution",
              "class": "default",
              "flag": "--resolution",
              "type": "string",
              "enumValues": [
                "4k"
              ],
              "canonicalize": "image-resolution-tier",
              "default": "4k",
              "required": false
            },
            {
              "name": "output_format",
              "class": "default",
              "flag": "--output-format",
              "type": "string",
              "enumValues": [
                "png",
                "jpeg"
              ],
              "canonicalize": "lowercase",
              "default": "png",
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        },
        {
          "endpointKey": "image-seedream-v5-lite-text",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "size",
              "class": "default",
              "flag": "--size",
              "type": "string",
              "default": "1440*2560",
              "required": false
            },
            {
              "name": "output_format",
              "class": "default",
              "flag": "--output-format",
              "type": "string",
              "enumValues": [
                "jpeg",
                "png"
              ],
              "canonicalize": "lowercase",
              "default": "png",
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        },
        {
          "endpointKey": "image-seedream-v5-lite-sequential",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "size",
              "class": "default",
              "flag": "--size",
              "type": "string",
              "default": "1440*2560",
              "required": false
            },
            {
              "name": "output_format",
              "class": "default",
              "flag": "--output-format",
              "type": "string",
              "enumValues": [
                "jpeg",
                "png"
              ],
              "canonicalize": "lowercase",
              "default": "png",
              "required": false
            },
            {
              "name": "max_images",
              "class": "intent",
              "flag": "--max-images",
              "type": "number",
              "min": 1,
              "max": 15,
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        },
        {
          "endpointKey": "image-seedream-v5-lite-edit",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "images",
              "class": "intent",
              "flag": "--reference-image",
              "type": "media-url",
              "mediaKind": "image",
              "repeatable": true,
              "required": true
            },
            {
              "name": "size",
              "class": "default",
              "flag": "--size",
              "type": "string",
              "default": "1440*2560",
              "required": false
            },
            {
              "name": "output_format",
              "class": "default",
              "flag": "--output-format",
              "type": "string",
              "enumValues": [
                "jpeg",
                "png"
              ],
              "canonicalize": "lowercase",
              "default": "png",
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        },
        {
          "endpointKey": "image-seedream-v5-lite-edit-sequential",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "images",
              "class": "intent",
              "flag": "--reference-image",
              "type": "media-url",
              "mediaKind": "image",
              "repeatable": true,
              "required": true
            },
            {
              "name": "size",
              "class": "default",
              "flag": "--size",
              "type": "string",
              "default": "1440*2560",
              "required": false
            },
            {
              "name": "output_format",
              "class": "default",
              "flag": "--output-format",
              "type": "string",
              "enumValues": [
                "jpeg",
                "png"
              ],
              "canonicalize": "lowercase",
              "default": "png",
              "required": false
            },
            {
              "name": "max_images",
              "class": "intent",
              "flag": "--max-images",
              "type": "number",
              "min": 1,
              "max": 15,
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        },
        {
          "endpointKey": "image-higgsfield-soul-text",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "aspect_ratio",
              "class": "default",
              "flag": "--aspect-ratio",
              "type": "string",
              "enumValues": [
                "9:16",
                "16:9",
                "4:3",
                "3:4",
                "1:1",
                "2:3",
                "3:2"
              ],
              "default": "1:1",
              "required": false
            },
            {
              "name": "style_id",
              "class": "intent",
              "flag": "--style-id",
              "type": "string",
              "required": false
            },
            {
              "name": "style_strength",
              "class": "intent",
              "flag": "--style-strength",
              "type": "number",
              "required": false
            },
            {
              "name": "seed",
              "class": "intent",
              "flag": "--seed",
              "type": "number",
              "required": false
            },
            {
              "name": "enhance_prompt",
              "class": "intent",
              "flag": "--enhance-prompt",
              "type": "boolean",
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        }
      ]
    },
    {
      "skill": "media-generation",
      "mode": "cli-runner",
      "surface": "flags",
      "verb": "generate-video",
      "domain": "media",
      "capability": "media-generation",
      "endpointKeys": [
        "video-seedance-2-5-text",
        "video-seedance-2-5-edit",
        "video-seedance-2-5-extend",
        "video-seedance-2-5-first-frame",
        "video-seedance-2-5-first-last-frame",
        "video-seedance-2-5-reference"
      ],
      "effect": "spend",
      "endpoints": [
        {
          "endpointKey": "video-seedance-2-5-text",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "resolution",
              "class": "default",
              "flag": "--resolution",
              "type": "string",
              "enumValues": [
                "480p",
                "720p"
              ],
              "canonicalize": "lowercase",
              "default": "720p",
              "required": false
            },
            {
              "name": "aspect_ratio",
              "class": "default",
              "flag": "--aspect-ratio",
              "type": "string",
              "enumValues": [
                "adaptive",
                "21:9",
                "16:9",
                "4:3",
                "1:1",
                "3:4",
                "9:16"
              ],
              "default": "adaptive",
              "required": false
            },
            {
              "name": "duration",
              "class": "default",
              "flag": "--duration",
              "type": "number",
              "default": 5,
              "required": false,
              "min": 4,
              "max": 30,
              "specialValues": [
                -1
              ]
            },
            {
              "name": "generate_audio",
              "class": "default",
              "flag": "--generate-audio",
              "type": "boolean",
              "default": true,
              "required": false
            },
            {
              "name": "output_format",
              "class": "default",
              "flag": "--output-format",
              "type": "string",
              "enumValues": [
                "mp4",
                "mov"
              ],
              "canonicalize": "lowercase",
              "default": "mp4",
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            },
            {
              "name": "requestDimensions",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        },
        {
          "endpointKey": "video-seedance-2-5-edit",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "resolution",
              "class": "default",
              "flag": "--resolution",
              "type": "string",
              "enumValues": [
                "480p",
                "720p"
              ],
              "canonicalize": "lowercase",
              "default": "720p",
              "required": false
            },
            {
              "name": "reference_images",
              "class": "intent",
              "flag": "--reference-image",
              "type": "media-url",
              "mediaKind": "image",
              "repeatable": true,
              "minItems": 1,
              "maxItems": 30,
              "required": false
            },
            {
              "name": "reference_videos",
              "class": "intent",
              "flag": "--reference-video",
              "type": "media-url",
              "mediaKind": "video",
              "repeatable": true,
              "minItems": 1,
              "maxItems": 10,
              "required": false
            },
            {
              "name": "reference_audios",
              "class": "intent",
              "flag": "--reference-audio",
              "type": "media-url",
              "mediaKind": "audio",
              "repeatable": true,
              "minItems": 1,
              "maxItems": 10,
              "required": false
            },
            {
              "name": "generate_audio",
              "class": "default",
              "flag": "--generate-audio",
              "type": "boolean",
              "default": true,
              "required": false
            },
            {
              "name": "output_format",
              "class": "default",
              "flag": "--output-format",
              "type": "string",
              "enumValues": [
                "mp4",
                "mov"
              ],
              "canonicalize": "lowercase",
              "default": "mp4",
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            },
            {
              "name": "requestDimensions",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        },
        {
          "endpointKey": "video-seedance-2-5-extend",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "resolution",
              "class": "default",
              "flag": "--resolution",
              "type": "string",
              "enumValues": [
                "480p",
                "720p"
              ],
              "canonicalize": "lowercase",
              "default": "720p",
              "required": false
            },
            {
              "name": "reference_images",
              "class": "intent",
              "flag": "--reference-image",
              "type": "media-url",
              "mediaKind": "image",
              "repeatable": true,
              "minItems": 1,
              "maxItems": 30,
              "required": false
            },
            {
              "name": "reference_videos",
              "class": "intent",
              "flag": "--reference-video",
              "type": "media-url",
              "mediaKind": "video",
              "repeatable": true,
              "minItems": 1,
              "maxItems": 10,
              "required": false
            },
            {
              "name": "reference_audios",
              "class": "intent",
              "flag": "--reference-audio",
              "type": "media-url",
              "mediaKind": "audio",
              "repeatable": true,
              "minItems": 1,
              "maxItems": 10,
              "required": false
            },
            {
              "name": "generate_audio",
              "class": "default",
              "flag": "--generate-audio",
              "type": "boolean",
              "default": true,
              "required": false
            },
            {
              "name": "output_format",
              "class": "default",
              "flag": "--output-format",
              "type": "string",
              "enumValues": [
                "mp4",
                "mov"
              ],
              "canonicalize": "lowercase",
              "default": "mp4",
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            },
            {
              "name": "requestDimensions",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        },
        {
          "endpointKey": "video-seedance-2-5-first-frame",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "first_frame",
              "class": "intent",
              "flag": "--first-frame",
              "type": "media-url",
              "mediaKind": "image",
              "required": true
            },
            {
              "name": "resolution",
              "class": "default",
              "flag": "--resolution",
              "type": "string",
              "enumValues": [
                "480p",
                "720p"
              ],
              "canonicalize": "lowercase",
              "default": "720p",
              "required": false
            },
            {
              "name": "duration",
              "class": "default",
              "flag": "--duration",
              "type": "number",
              "default": 5,
              "required": false,
              "min": 4,
              "max": 30,
              "specialValues": [
                -1
              ]
            },
            {
              "name": "generate_audio",
              "class": "default",
              "flag": "--generate-audio",
              "type": "boolean",
              "default": true,
              "required": false
            },
            {
              "name": "output_format",
              "class": "default",
              "flag": "--output-format",
              "type": "string",
              "enumValues": [
                "mp4",
                "mov"
              ],
              "canonicalize": "lowercase",
              "default": "mp4",
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            },
            {
              "name": "requestDimensions",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        },
        {
          "endpointKey": "video-seedance-2-5-first-last-frame",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "first_frame",
              "class": "intent",
              "flag": "--first-frame",
              "type": "media-url",
              "mediaKind": "image",
              "required": true
            },
            {
              "name": "last_frame",
              "class": "intent",
              "flag": "--last-frame",
              "type": "media-url",
              "mediaKind": "image",
              "required": true
            },
            {
              "name": "resolution",
              "class": "default",
              "flag": "--resolution",
              "type": "string",
              "enumValues": [
                "480p",
                "720p"
              ],
              "canonicalize": "lowercase",
              "default": "720p",
              "required": false
            },
            {
              "name": "generate_audio",
              "class": "default",
              "flag": "--generate-audio",
              "type": "boolean",
              "default": true,
              "required": false
            },
            {
              "name": "output_format",
              "class": "default",
              "flag": "--output-format",
              "type": "string",
              "enumValues": [
                "mp4",
                "mov"
              ],
              "canonicalize": "lowercase",
              "default": "mp4",
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            },
            {
              "name": "requestDimensions",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        },
        {
          "endpointKey": "video-seedance-2-5-reference",
          "fields": [
            {
              "name": "prompt",
              "class": "intent",
              "flag": "--prompt",
              "type": "string",
              "required": true
            },
            {
              "name": "resolution",
              "class": "default",
              "flag": "--resolution",
              "type": "string",
              "enumValues": [
                "480p",
                "720p"
              ],
              "canonicalize": "lowercase",
              "default": "720p",
              "required": false
            },
            {
              "name": "aspect_ratio",
              "class": "default",
              "flag": "--aspect-ratio",
              "type": "string",
              "enumValues": [
                "adaptive",
                "21:9",
                "16:9",
                "4:3",
                "1:1",
                "3:4",
                "9:16"
              ],
              "default": "adaptive",
              "required": false
            },
            {
              "name": "duration",
              "class": "default",
              "flag": "--duration",
              "type": "number",
              "default": 5,
              "required": false,
              "min": 4,
              "max": 30,
              "specialValues": [
                -1
              ]
            },
            {
              "name": "reference_images",
              "class": "intent",
              "flag": "--reference-image",
              "type": "media-url",
              "mediaKind": "image",
              "repeatable": true,
              "minItems": 1,
              "maxItems": 30,
              "required": false
            },
            {
              "name": "reference_videos",
              "class": "intent",
              "flag": "--reference-video",
              "type": "media-url",
              "mediaKind": "video",
              "repeatable": true,
              "minItems": 1,
              "maxItems": 10,
              "required": false
            },
            {
              "name": "reference_audios",
              "class": "intent",
              "flag": "--reference-audio",
              "type": "media-url",
              "mediaKind": "audio",
              "repeatable": true,
              "minItems": 1,
              "maxItems": 10,
              "required": false
            },
            {
              "name": "generate_audio",
              "class": "default",
              "flag": "--generate-audio",
              "type": "boolean",
              "default": true,
              "required": false
            },
            {
              "name": "output_format",
              "class": "default",
              "flag": "--output-format",
              "type": "string",
              "enumValues": [
                "mp4",
                "mov"
              ],
              "canonicalize": "lowercase",
              "default": "mp4",
              "required": false
            },
            {
              "name": "operationId",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            },
            {
              "name": "requestDimensions",
              "class": "runner-managed",
              "flag": null,
              "type": "string",
              "required": false
            }
          ]
        }
      ]
    }
  ]
} as const;
