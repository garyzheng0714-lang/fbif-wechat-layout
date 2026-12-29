// rule-defaults.gen.js — 内置规则默认值。
// 【生成文件】由 `go run . -emit-rule-defaults`（npm run gen:rule-defaults）从 api/rule_*.go 生成，请勿手改。
// 真相是服务端 /api/rules；这里只给离线兜底、规则后台默认和考卷用，启动期一致性校验兜底。

// FoodTalks 编辑页认不出账号时回落的网站账号（红线 21）
export const FOODTALKS_SITE_ACCOUNT_ID = "ft-default";

// 公共数字参数的取值范围（服务端保存时按它校验）
export const RULE_FIELD_LIMITS = {
  "attribution_font_size": {
    "max": 20,
    "min": 10
  },
  "author_font_size": {
    "max": 20,
    "min": 10
  },
  "banner_overlay_alpha": {
    "max": 1,
    "min": 0
  },
  "banner_title_box_height": {
    "max": 220,
    "min": 40
  },
  "banner_title_font_size": {
    "max": 80,
    "min": 24
  },
  "banner_title_line_height": {
    "max": 100,
    "min": 32
  },
  "banner_title_max_lines": {
    "max": 4,
    "min": 1
  },
  "banner_title_width": {
    "max": 1000,
    "min": 300
  },
  "banner_title_x": {
    "max": 400,
    "min": 0
  },
  "banner_title_y": {
    "max": 220,
    "min": 0
  },
  "blockquote_border_width": {
    "max": 8,
    "min": 0
  },
  "blockquote_padding_left": {
    "max": 32,
    "min": 0
  },
  "caption_font_size": {
    "max": 18,
    "min": 10
  },
  "decorative_image_max_px": {
    "max": 1000,
    "min": 120
  },
  "font_size": {
    "max": 24,
    "min": 12
  },
  "footer_note_font_size": {
    "max": 20,
    "min": 10
  },
  "h1_font_size": {
    "max": 32,
    "min": 14
  },
  "h2_font_size": {
    "max": 24,
    "min": 12
  },
  "heading_size": {
    "max": 32,
    "min": 14
  },
  "image_margin_x": {
    "max": 28,
    "min": 0
  },
  "letter_spacing": {
    "max": 0.2,
    "min": 0
  },
  "line_height": {
    "max": 3,
    "min": 1
  },
  "md_heading_max_chars": {
    "max": 120,
    "min": 10
  },
  "more_articles_slots": {
    "max": 8,
    "min": 0
  },
  "paragraph_gap": {
    "max": 48,
    "min": 0
  },
  "paragraph_margin_x": {
    "max": 28,
    "min": 0
  },
  "table_cell_padding": {
    "max": 24,
    "min": 0
  },
  "table_font_size": {
    "max": 24,
    "min": 12
  },
  "tip_font_size": {
    "max": 20,
    "min": 10
  },
  "toc_title_size": {
    "max": 24,
    "min": 12
  },
  "unpublish_window_hours": {
    "max": 720,
    "min": 0
  }
};

// FBIF 公众号内置规则的扁平参数（不含模块）
export const FBIF_CONFIG = {
  "attribution_font_size": "15",
  "banner_overlay_alpha": "0.47058823529411764",
  "banner_title_box_height": "116",
  "banner_title_font_size": "48",
  "banner_title_line_height": "70",
  "banner_title_max_lines": "2",
  "banner_title_width": "878",
  "banner_title_x": "61",
  "banner_title_y": "92",
  "blockquote_border_width": "3",
  "blockquote_padding_left": "12",
  "caption_font_size": "12",
  "decorative_image_max_px": "640",
  "font_family": "PingFang SC",
  "font_size": "15",
  "footer_enabled": true,
  "heading_size": "18",
  "letter_spacing": "0.034",
  "line_height": "1.75",
  "link_color": "#0070C0",
  "md_heading_max_chars": "60",
  "more_articles_default_cards": [
    {
      "href": "https://mp.weixin.qq.com/s?__biz=MzA3ODEzMjg5Mg==&mid=2652909589&idx=1&sn=d0bdeacee2b1ba7f03e48b38f91bbefa&scene=21",
      "imgurl": "https://mmbiz.qpic.cn/sz_mmbiz_jpg/6JHhlvvjTRHibhuMnzJTuvhqr6Neq7ib00icPLXRyof5H9ARUnw9eWIshgyHibyfVXtgSRkWmOP2MWZjHLLbFec9VAFSYH6ZsarKf2LUC4ONEkE/0?wx_fmt=jpeg",
      "title": "没想到！英国人把豆腐做到英国第一，还像卖衣服一样出XXL超大号！"
    },
    {
      "href": "https://mp.weixin.qq.com/s?__biz=MzA3ODEzMjg5Mg==&mid=2652916388&idx=1&sn=b5605734c9c27ce2f8d54a6534b6543d&scene=21",
      "imgurl": "https://mmbiz.qpic.cn/sz_mmbiz_jpg/6JHhlvvjTREtc1dUPY9VokWQTtQsdevBIcfoMMavrQNSVFoce8gDOtTqlWhciadMP6VJwzErl7HnzECBECMMILEXt653GCeub3nDZ8VrvTsM/0?wx_fmt=jpeg",
      "title": "做了20年糖，她把豆腐棒放在鸡胸肉旁边，5年卖出1亿根"
    },
    {
      "href": "https://mp.weixin.qq.com/s?__biz=MzA3ODEzMjg5Mg==&mid=2652906407&idx=1&sn=7ede62b74d3a5750c2c95ca40c216290&scene=21",
      "imgurl": "https://mmbiz.qpic.cn/sz_mmbiz_jpg/6JHhlvvjTRGEHDwCvfSmEXO9VBXpibZHE3ZqLYicsIyhfiajfq9MNduKq03KbDeqU0iaj3WEQeBEY2j0mSCetzD1Jdic1iciaL7M1KZjHu8x5TLdmM/0?wx_fmt=jpeg",
      "title": "日本最牛包子铺，单店年销2329万，怎么做到的？"
    }
  ],
  "more_articles_enabled": true,
  "more_articles_slots": "3",
  "muted_color": "#888888",
  "paragraph_gap": "20",
  "paragraph_margin_x": "8",
  "skip_upload": true,
  "table_border_color": "#e5e7eb",
  "table_cell_padding": "8",
  "table_font_size": "15",
  "table_header_bg": "#01396a",
  "table_header_bold": true,
  "table_header_text_color": "#ffffff",
  "text_color": "#544545",
  "unpublish_window_hours": "8"
};

// 更多文章默认卡片
export const MORE_ARTICLES_DEFAULT_CARDS = [
  {
    "href": "https://mp.weixin.qq.com/s?__biz=MzA3ODEzMjg5Mg==&mid=2652909589&idx=1&sn=d0bdeacee2b1ba7f03e48b38f91bbefa&scene=21",
    "imgurl": "https://mmbiz.qpic.cn/sz_mmbiz_jpg/6JHhlvvjTRHibhuMnzJTuvhqr6Neq7ib00icPLXRyof5H9ARUnw9eWIshgyHibyfVXtgSRkWmOP2MWZjHLLbFec9VAFSYH6ZsarKf2LUC4ONEkE/0?wx_fmt=jpeg",
    "title": "没想到！英国人把豆腐做到英国第一，还像卖衣服一样出XXL超大号！"
  },
  {
    "href": "https://mp.weixin.qq.com/s?__biz=MzA3ODEzMjg5Mg==&mid=2652916388&idx=1&sn=b5605734c9c27ce2f8d54a6534b6543d&scene=21",
    "imgurl": "https://mmbiz.qpic.cn/sz_mmbiz_jpg/6JHhlvvjTREtc1dUPY9VokWQTtQsdevBIcfoMMavrQNSVFoce8gDOtTqlWhciadMP6VJwzErl7HnzECBECMMILEXt653GCeub3nDZ8VrvTsM/0?wx_fmt=jpeg",
    "title": "做了20年糖，她把豆腐棒放在鸡胸肉旁边，5年卖出1亿根"
  },
  {
    "href": "https://mp.weixin.qq.com/s?__biz=MzA3ODEzMjg5Mg==&mid=2652906407&idx=1&sn=7ede62b74d3a5750c2c95ca40c216290&scene=21",
    "imgurl": "https://mmbiz.qpic.cn/sz_mmbiz_jpg/6JHhlvvjTRGEHDwCvfSmEXO9VBXpibZHE3ZqLYicsIyhfiajfq9MNduKq03KbDeqU0iaj3WEQeBEY2j0mSCetzD1Jdic1iciaL7M1KZjHu8x5TLdmM/0?wx_fmt=jpeg",
    "title": "日本最牛包子铺，单店年销2329万，怎么做到的？"
  }
];

// FoodTalks 什么是系列版式账号
export const FOODTALKS_SERIES_SITE_ACCOUNT_ID = "ft-series";

// FoodTalks 项目二维码
export const SITE_PROJECT_ASSETS = [
  {
    "height": 267,
    "id": "ft_footer_fbif_expo_qr",
    "label": "FBIF食品创新展二维码",
    "scope": "ft-default",
    "tags": [
      "FBIF",
      "二维码",
      "页脚"
    ],
    "type": "image",
    "url": "/assets/foodtalks-site/fbif-expo-qr.jpg",
    "usage": "qr_account",
    "width": 600
  },
  {
    "height": 267,
    "id": "ft_footer_fbif_mp_qr",
    "label": "FBIF食品饮料创新二维码",
    "scope": "ft-default",
    "tags": [
      "FBIF",
      "二维码",
      "页脚"
    ],
    "type": "image",
    "url": "/assets/foodtalks-site/fbif-mp-qr.jpg",
    "usage": "qr_account",
    "width": 600
  }
];

// FoodTalks 常规版式底部拖尾多方案默认
export const SITE_BOTTOM_BLOCKS = {
  "active_preset_id": "fbif-original",
  "enabled": true,
  "presets": [
    {
      "blocks": {
        "biz_coop": {
          "display_name": "商务合作",
          "enabled": true,
          "fields": {
            "html_lines": [
              "<p style=\"text-align: left;\"><em><span style=\"color: #7f7f7f; font-size: 14px;\">*<a style=\"text-decoration: underline; color: #105b89;\" href=\"https://mp.foodtalks.cn/\" target=\"_blank\" rel=\"noopener\">资讯投稿</a>欢迎点击提交，商务合作请查看&ldquo;<a style=\"text-decoration: underline; color: #105b89;\" href=\"https://www.foodtalks.cn/news/30752\" target=\"_blank\" rel=\"noopener\">FoodTalks商务合作方案</a>&rdquo;，并联系Bobo。</span></em></p>",
              "<p><img class=\"mc-img\" style=\"display: block; margin-left: auto; margin-right: auto; max-width: 100%; height: auto;\" src=\"{{asset#ft_footer_bobo_card}}\" alt=\"Bobo二维码\" width=\"600\" /></p>"
            ]
          },
          "frontend_editable": true,
          "type": "rich_html"
        },
        "follow_account": {
          "display_name": "关注公众号",
          "enabled": true,
          "fields": {
            "html_lines": [
              "<p style=\"color: #01396a; font-size: 20px;\"><strong>关注公众号</strong></p>",
              "<p><br /></p>",
              "<p><img class=\"mc-img\" style=\"display: block; margin-left: auto; margin-right: auto;\" src=\"{{asset#ft_footer_account_qr}}\" alt=\"\" width=\"600\" height=\"221\" /></p>"
            ]
          },
          "frontend_editable": true,
          "type": "rich_html"
        },
        "join_group": {
          "display_name": "加入微信群",
          "enabled": true,
          "fields": {
            "html_lines": [
              "<p style=\"color: #01396a; font-size: 20px;\"><strong>加入微信群</strong></p>",
              "<p><br /></p>",
              "<p><img class=\"mc-img\" style=\"display: block; margin-left: auto; margin-right: auto;\" src=\"{{asset#ft_footer_group_qr}}\" alt=\"00\" width=\"600\" height=\"267\" /></p>",
              "<p style=\"text-align: left;\"><em><span style=\"color: #7f7f7f; font-size: 14px;\">*如遇二维码失效无法加群，请联系工作人员Lemon（微信号：FBIF_Lemon）。</span></em></p>"
            ]
          },
          "frontend_editable": true,
          "type": "rich_html"
        },
        "logo": {
          "display_name": "品牌标志",
          "enabled": true,
          "fields": {
            "html_lines": [
              "<p><img style=\"max-width: 100%; height: 27px; width: 126px;\" src=\"{{asset#ft_footer_logo}}\" alt=\"FoodTalks logo\" width=\"130\" height=\"27\" border=\"0\" /></p>"
            ]
          },
          "frontend_editable": true,
          "type": "rich_html"
        },
        "more_info": {
          "display_name": "获取更多内容",
          "enabled": true,
          "fields": {
            "html_lines": [
              "<p>点击获取更多<a style=\"text-decoration: underline; color: #105b89;\" href=\"https://www.foodtalks.cn/\" target=\"_blank\" rel=\"noopener\">全球食品资讯</a></p>"
            ]
          },
          "type": "rich_html"
        }
      },
      "id": "fbif-original",
      "name": "常规拖尾",
      "order": [
        "biz_coop",
        "join_group",
        "follow_account",
        "logo",
        "more_info"
      ],
      "tip_mode": "always"
    },
    {
      "blocks": {
        "follow_expo": {
          "display_name": "关注FBIF食品创新展",
          "enabled": true,
          "fields": {
            "image": "{{asset#ft_footer_fbif_expo_qr}}",
            "note": "",
            "title": "关注FBIF食品创新展",
            "title_color": "#01396a",
            "title_size": 20,
            "width": 600
          },
          "frontend_editable": true,
          "type": "titled_image"
        },
        "follow_fbif_mp": {
          "display_name": "关注FBIF食品饮料创新公众号",
          "enabled": true,
          "fields": {
            "image": "{{asset#ft_footer_fbif_mp_qr}}",
            "note": "",
            "title": "关注FBIF食品饮料创新公众号",
            "title_color": "#01396a",
            "title_size": 20,
            "width": 600
          },
          "frontend_editable": true,
          "type": "titled_image"
        },
        "logo": {
          "display_name": "品牌标志",
          "enabled": true,
          "fields": {
            "html_lines": [
              "<p><img style=\"max-width: 100%; height: 27px; width: 126px;\" src=\"{{asset#ft_footer_logo}}\" alt=\"FoodTalks logo\" width=\"130\" height=\"27\" border=\"0\" /></p>"
            ]
          },
          "frontend_editable": true,
          "type": "rich_html"
        },
        "more_info": {
          "display_name": "获取更多内容",
          "enabled": true,
          "fields": {
            "html_lines": [
              "<p>点击获取更多<a style=\"text-decoration: underline; color: #105b89;\" href=\"https://www.foodtalks.cn/\" target=\"_blank\" rel=\"noopener\">全球食品资讯</a></p>"
            ]
          },
          "type": "rich_html"
        }
      },
      "id": "project-article",
      "match_sources": [
        "FBIF食品创新展"
      ],
      "name": "项目推文",
      "order": [
        "follow_expo",
        "follow_fbif_mp",
        "logo",
        "more_info"
      ],
      "tip_mode": "repost_only"
    },
    {
      "blocks": {
        "biz_coop": {
          "display_name": "商务合作",
          "enabled": true,
          "fields": {
            "html_lines": [
              "<p style=\"text-align: left;\"><em><span style=\"color: #7f7f7f; font-size: 14px;\">*<a style=\"text-decoration: underline; color: #105b89;\" href=\"https://mp.foodtalks.cn/\" target=\"_blank\" rel=\"noopener\">资讯投稿</a>欢迎点击提交，商务合作请查看&ldquo;<a style=\"text-decoration: underline; color: #105b89;\" href=\"https://www.foodtalks.cn/news/30752\" target=\"_blank\" rel=\"noopener\">FoodTalks商务合作方案</a>&rdquo;，并联系Bobo。</span></em></p>",
              "<p><img class=\"mc-img\" style=\"display: block; margin-left: auto; margin-right: auto; max-width: 100%; height: auto;\" src=\"{{asset#ft_footer_bobo_card}}\" alt=\"Bobo二维码\" width=\"600\" /></p>"
            ]
          },
          "frontend_editable": true,
          "type": "rich_html"
        },
        "follow_account": {
          "display_name": "关注公众号",
          "enabled": false,
          "fields": {
            "html_lines": [
              "<p style=\"color: #01396a; font-size: 20px;\"><strong>关注公众号</strong></p>",
              "<p><br /></p>",
              "<p><img class=\"mc-img\" style=\"display: block; margin-left: auto; margin-right: auto;\" src=\"{{asset#ft_footer_account_qr}}\" alt=\"\" width=\"600\" height=\"221\" /></p>"
            ]
          },
          "frontend_editable": true,
          "type": "rich_html"
        },
        "join_group": {
          "display_name": "加入微信群",
          "enabled": false,
          "fields": {
            "html_lines": [
              "<p style=\"color: #01396a; font-size: 20px;\"><strong>加入微信群</strong></p>",
              "<p><br /></p>",
              "<p><img class=\"mc-img\" style=\"display: block; margin-left: auto; margin-right: auto;\" src=\"{{asset#ft_footer_group_qr}}\" alt=\"00\" width=\"600\" height=\"267\" /></p>",
              "<p style=\"text-align: left;\"><em><span style=\"color: #7f7f7f; font-size: 14px;\">*如遇二维码失效无法加群，请联系工作人员Lemon（微信号：FBIF_Lemon）。</span></em></p>"
            ]
          },
          "frontend_editable": true,
          "type": "rich_html"
        },
        "logo": {
          "display_name": "品牌标志",
          "enabled": false,
          "fields": {
            "html_lines": [
              "<p><img style=\"max-width: 100%; height: 27px; width: 126px;\" src=\"{{asset#ft_footer_logo}}\" alt=\"FoodTalks logo\" width=\"130\" height=\"27\" border=\"0\" /></p>"
            ]
          },
          "frontend_editable": true,
          "type": "rich_html"
        },
        "more_info": {
          "display_name": "获取更多内容",
          "enabled": false,
          "fields": {
            "html_lines": [
              "<p>点击获取更多<a style=\"text-decoration: underline; color: #105b89;\" href=\"https://www.foodtalks.cn/\" target=\"_blank\" rel=\"noopener\">全球食品资讯</a></p>"
            ]
          },
          "type": "rich_html"
        }
      },
      "id": "repost-simple",
      "name": "简版拖尾",
      "order": [
        "biz_coop",
        "join_group",
        "follow_account",
        "logo",
        "more_info"
      ],
      "tip_mode": "always"
    }
  ],
  "schema_version": 2
};

// FoodTalks 网站内置行为规则
export const SITE_BEHAVIOR = {
  "author_regex": "^\\s*作者[：:]\\s*",
  "lists": {
    "image_caption_keywords": [
      "图片来源",
      "资料来源",
      "数据来源",
      "来源",
      "制图",
      "截图",
      "图注",
      "注：",
      "Source",
      "Photo",
      "Image",
      "Credit"
    ],
    "repost_actions": [
      "星标",
      "关注",
      "扫码",
      "扫描",
      "长按",
      "订阅",
      "添加",
      "加入",
      "进群",
      "加群"
    ],
    "repost_captions": [
      "获取最新行业资讯",
      "获取更多资讯",
      "获取最新资讯",
      "获取更多内容",
      "领取资料",
      "点击下方图片，可直接阅读"
    ],
    "repost_credits": [
      "作者",
      "撰文",
      "撰稿",
      "本文作者为",
      "本文作者",
      "原文作者",
      "文"
    ],
    "repost_decorations": [
      "★",
      "☆",
      "▼",
      "▲",
      "◆",
      "●",
      "✦"
    ],
    "repost_quote_pairs": [
      "“”",
      "「」",
      "『』",
      "‘’",
      "\"\""
    ],
    "repost_recommendations": [
      "视频号推荐内容",
      "视频号推荐",
      "往期推荐",
      "更多精彩内容",
      "推荐阅读",
      "往期好文",
      "每日热文推荐",
      "更多精彩文章"
    ],
    "repost_rights": [
      "版权声明",
      "版权所有",
      "未经授权",
      "未经许可",
      "如有侵权",
      "侵权请联系",
      "不得转载",
      "图片来源于网络"
    ],
    "repost_sources": [
      "资料来源",
      "数据来源",
      "参考文献",
      "参考资料",
      "参考来源"
    ],
    "repost_targets": [
      "公众号",
      "视频号",
      "本号",
      "二维码",
      "社群",
      "读者群",
      "交流群",
      "微信群",
      "小助理",
      "小助手",
      "客服微信"
    ],
    "title_keywords": [
      "背景",
      "简介",
      "总结",
      "分析",
      "案例",
      "介绍",
      "概述",
      "结论",
      "展望"
    ],
    "wechat_tip_signatures": [
      "欢迎转发朋友圈",
      "后台回复.{0,4}转载",
      "投稿与商务合作",
      "(?i)fbifmedia",
      "(?i)微信[：:]\\s*FBIF_"
    ],
    "wechat_trailer_markers": [
      "/\\s*更多文章\\s*/",
      "/\\s*1000\\s*个食品创新案例\\s*/",
      "预览时标签不可点",
      "加入微信群",
      "关注公众号",
      "点击获取更多",
      "长按.{0,4}识别.{0,2}二维码",
      "扫码.{0,4}(?:加群|关注|进群)"
    ]
  },
  "params": {
    "biz_coop_line_regex": {
      "default": "^\\s*(?:商务合作对接请点击|如有合作意向)",
      "type": "string"
    },
    "caption_lead_regex": {
      "default": "(?i)^(?:(?:图|图注|图片|上图|下图|表|制图|截图|拍摄|摄影|注|排版|设计|选题|Source|Photo|Image|Credit)\\s*[：:]|(?:资料来源|数据来源|图片来源|图源|来源|出处|作者|编辑|编审|责编|主编|美编|出品|策划|撰文|撰稿|校对|审校|文)\\s*[：:｜|丨]|(?:图片来源|图源|作者|撰文|撰稿|文|编辑|编审|责编|主编|出品|来源|出处)\\s*[/／]\\s*[^。！？!?，,；;]{1,24}$)",
      "type": "string"
    },
    "docx_preamble_author_regex": {
      "default": "(?i)^[\\s　]*(作者|Author)\\s*[:：]",
      "type": "string"
    },
    "fbif_source_pattern": {
      "default": "(?i)FBIF|食品饮料创新|FoodInnovation",
      "type": "string"
    },
    "footer_note_regex": {
      "default": "^(?:本文(?:未标注来源|作者\\s*[：:]|图片来源)|图片均来自|[*＊]\\s*注[：:])",
      "type": "string"
    },
    "image_caption_prefix_regex": {
      "default": "(?i)^(图|图注|图片|上图|下图|表|资料来源|数据来源|图片来源|来源|注|Source|Photo|Image|Credit)\\s*[：:\\s\\d]",
      "type": "string"
    },
    "repost_source_regex": {
      "default": "^(?:来源|出处)[：:]\\s*(.+)$",
      "type": "string"
    },
    "tail_credit_regex": {
      "default": "^(?:(?:来源|出处|作者|编辑|编审|[责主美]编|总编辑|新媒体编辑|中文编辑|英文来源|视觉|新视觉|创意|出品|策划|监制|撰[文稿]|排版|设计|校对|审[校核]|选题|[翻编]译|采访|文)(?:\\s*[/／、]\\s*(?:来源|出处|作者|编辑|编审|[责主美]编|总编辑|新媒体编辑|中文编辑|英文来源|视觉|新视觉|创意|出品|策划|监制|撰[文稿]|排版|设计|校对|审[校核]|选题|[翻编]译|采访|文))?\\s*[：:｜|丨]\\s*\\S|(?:作者|撰[文稿]|文|编辑|编审|[责主]编|出品|来源|出处)\\s*[/／]\\s*[^。！？!?，,；;]{1,24}$)",
      "type": "string"
    }
  },
  "ref_header_regex": "^\\s*参考(?:来源|资料)[：:]?\\s*$",
  "ref_item_regex": "^\\s*\\[\\d+\\]",
  "templates": {
    "author_line_repost_prefix": "本文为{source}原创",
    "author_line_repost_suffix": "，转载请联系出处。",
    "ref_header_label": "参考来源：",
    "site_tip_prefix_fbif": "*本文为FBIF食品饮料创新（ID：FoodInnovation）原创",
    "site_tip_prefix_repost": "*本文为转载文章",
    "site_tip_suffix": "，不代表FoodTalks立场，转载请联系出处。",
    "tip_title_default": "提示："
  },
  "tip_regex": "^\\s*提示[：:]"
};

// FoodTalks 网站图宽
export const SITE_IMAGE_WIDTH = {
  "width": 600,
  "portrait_px": 375,
  "landscape_px": 600,
  "qr_px": 150,
  "qr_max_natural_px": 300,
  "long_px": 400,
  "long_min_ratio": 1.7,
  "portrait_min_px": 300
};

// FoodTalks 各账号规则读不到时的离线兜底
export const SITE_RULE_FALLBACK = {
  "ft-default": {
    "behavior": {},
    "config": {
      "tip_title_color": "#01396a",
      "tip_body_color": "#7f7f7f",
      "author_font_size": "14",
      "tip_font_size": "14",
      "image": {
        "width": 600,
        "portrait_px": 375,
        "landscape_px": 600,
        "qr_px": 150,
        "qr_max_natural_px": 300,
        "long_px": 400,
        "long_min_ratio": 1.7,
        "portrait_min_px": 300
      }
    }
  },
  "ft-series": {
    "behavior": {
      "params": {
        "site_variant": {
          "type": "string",
          "default": "ft-series"
        }
      }
    },
    "config": {
      "tip_title_color": "#01396a",
      "tip_body_color": "#7f7f7f",
      "author_font_size": "14",
      "tip_font_size": "14",
      "image": {
        "width": 600,
        "portrait_px": 375,
        "landscape_px": 600,
        "qr_px": 150,
        "qr_max_natural_px": 300,
        "long_px": 400,
        "long_min_ratio": 1.7,
        "portrait_min_px": 300
      },
      "text_color": "#333333",
      "muted_color": "#7f7f7f",
      "footer_note_color": "#7f7f7f",
      "table_border_color": "#7f7f7f"
    }
  }
};

// 什么是系列公众号内置参数（不含模块）
export const SERIES_CONFIG = {
  "attribution_font_size": "14",
  "caption_font_size": "12",
  "font_size": "15",
  "footer_enabled": false,
  "footer_note_color": "#7f7f7f",
  "footer_note_font_size": "12",
  "h1_font_size": "20",
  "h2_font_size": "16",
  "heading_color": "#02396b",
  "link_color": "#02396b",
  "more_articles_enabled": false,
  "more_articles_slots": "0",
  "muted_color": "#888888",
  "paragraph_gap": "20",
  "paragraph_margin_x": "8",
  "table_border_color": "#888888",
  "table_cell_padding": "8",
  "table_font_size": "15",
  "table_header_bg": "#02396b",
  "table_header_bold": true,
  "table_header_text_color": "#ffffff",
  "text_color": "#544545",
  "toc_title_size": "16"
};

// 什么是系列公众号内置行为规则
export const SERIES_BEHAVIOR = {
  "lists": {
    "image_caption_keywords": [
      "图片来源",
      "资料来源",
      "数据来源",
      "图源",
      "来源",
      "制图",
      "截图",
      "图注",
      "注：",
      "Source",
      "Photo",
      "Image",
      "Credit"
    ]
  },
  "params": {
    "biz_coop_replace_regex": {
      "default": "^\\s*商务合作对接请点击",
      "type": "string"
    },
    "contact_field_regex": {
      "default": "^(地址|地點|地点|官网|官網|网址|網址|网站|網站|电话|電話|联系电话|联系方式|邮箱|郵箱|邮件|手机|手機|微信|公众号|公眾號|传真|傳真|Tel|Phone|Email|E-?mail|Add|Address|Web|Website)\\s*[：:]",
      "type": "string"
    },
    "contact_section_regex": {
      "default": "联系",
      "type": "string"
    },
    "content_start_signal": {
      "default": "firstImage",
      "type": "string"
    },
    "footer_note_regex": {
      "default": "^本文(?:未标注来源图片/数据均来自|作者\\s*[：:]|图片来源)|图片均来自",
      "type": "string"
    },
    "front_matter_scan_limit": {
      "default": 25,
      "type": "number"
    },
    "level1_regex": {
      "default": "^[一二三四五六七八九十百零]+\\s*[、.．]\\s*",
      "type": "string"
    },
    "level2_regex": {
      "default": "^[（(]\\s*[一二三四五六七八九十百零]+\\s*[)）]",
      "type": "string"
    },
    "recommended_reading_regex": {
      "default": "^\\s*(相关阅读|推荐阅读)\\s*[：:]\\s*$",
      "type": "string"
    },
    "ref_item_regex": {
      "default": "^\\s*\\[\\d+\\]",
      "type": "string"
    },
    "ref_section_regex": {
      "default": "^(参考(来源|文献|资料|链接)|信息来源)\\s*[：:]?\\s*$",
      "type": "string"
    },
    "tip_item_regex": {
      "default": "^\\s*[*＊·]",
      "type": "string"
    },
    "tip_label_regex": {
      "default": "^提示\\s*[：:]\\s*$",
      "type": "string"
    },
    "toc_marker_regex": {
      "default": "^目录\\s*$",
      "type": "string"
    }
  },
  "templates": {
    "biz_coop_replacement": "如有合作意向，请移至“{contact_section}”获取联系方式",
    "recommended_reading_note": "查看更多推荐阅读，请拉至文末点击“阅读原文”访问FoodTalks网站",
    "ref_header_label": "参考来源："
  }
};

// 什么是系列素材（序号图、群二维码、名片、尾部默认组合）
export const SERIES_MATERIALS = {
  "sections": {
    "1": "/assets/foodtalks-series/sections/01.png",
    "10": "/assets/foodtalks-series/sections/10.png",
    "11": "/assets/foodtalks-series/sections/11.png",
    "12": "/assets/foodtalks-series/sections/12.png",
    "2": "/assets/foodtalks-series/sections/02.png",
    "3": "/assets/foodtalks-series/sections/03.png",
    "4": "/assets/foodtalks-series/sections/04.png",
    "5": "/assets/foodtalks-series/sections/05.png",
    "6": "/assets/foodtalks-series/sections/06.png",
    "7": "/assets/foodtalks-series/sections/07.png",
    "8": "/assets/foodtalks-series/sections/08.png",
    "9": "/assets/foodtalks-series/sections/09.png"
  },
  "groups": {
    "调味品": "/assets/foodtalks-series/groups/seasoning.png",
    "乳品": "/assets/foodtalks-series/groups/dairy.png",
    "零食": "/assets/foodtalks-series/groups/snack.png",
    "饮料": "/assets/foodtalks-series/groups/beverage.png",
    "包装": "/assets/foodtalks-series/groups/packaging.png",
    "奶酪": "/assets/foodtalks-series/groups/cheese.png",
    "食品供需对接": "/assets/foodtalks-series/groups/supply-demand.png",
    "烘焙": "/assets/foodtalks-series/groups/bakery.png",
    "功能性食品": "/assets/foodtalks-series/groups/functional.png",
    "新茶饮": "/assets/foodtalks-series/groups/tea.png",
    "冰淇淋": "/assets/foodtalks-series/groups/icecream.png",
    "配料": "/assets/foodtalks-series/groups/ingredient.png",
    "营销": "/assets/foodtalks-series/groups/marketing.png",
    "渠道": "/assets/foodtalks-series/groups/channel.png",
    "代工": "/assets/foodtalks-series/groups/oem.png",
    "酒类": "/assets/foodtalks-series/groups/alcohol.png",
    "食品资讯": "/assets/foodtalks-series/groups/news.png",
    "方便速食": "/assets/foodtalks-series/groups/convenience.png"
  },
  "cards": {
    "Aimee": "/assets/foodtalks-series/cards/aimee.jpg",
    "Charlie": "/assets/foodtalks-series/cards/charlie.jpg",
    "Eileen": "/assets/foodtalks-series/cards/eileen.jpg",
    "Erica": "/assets/foodtalks-series/cards/erica.jpg",
    "Estelle": "/assets/foodtalks-series/cards/estelle.jpg",
    "Isaac": "/assets/foodtalks-series/cards/isaac.jpg",
    "Justine": "/assets/foodtalks-series/cards/justine.jpg",
    "Kee": "/assets/foodtalks-series/cards/kee.jpg",
    "Lan": "/assets/foodtalks-series/cards/lan.jpg",
    "Rain": "/assets/foodtalks-series/cards/rain.jpg",
    "Renee": "/assets/foodtalks-series/cards/renee.jpg",
    "Soso": "/assets/foodtalks-series/cards/soso.jpg",
    "Tiki": "/assets/foodtalks-series/cards/tiki.jpg",
    "Tina": "/assets/foodtalks-series/cards/tina.jpg",
    "Yisa": "/assets/foodtalks-series/cards/yisa.jpg"
  },
  "author_card_aliases": {
    "Ian": "Lan"
  },
  "footer_default": {
    "author_card": "",
    "bd_card": "Eileen",
    "group": "包装"
  }
};

// FoodTalks食品资讯公众号内置行为规则
export const FOODTALKS_MP_BEHAVIOR = {
  "lists": {
    "image_caption_keywords": [
      "图片来源",
      "资料来源",
      "数据来源",
      "图源",
      "来源",
      "制图",
      "截图",
      "图注",
      "注：",
      "Source",
      "Photo",
      "Image",
      "Credit"
    ]
  },
  "params": {
    "biz_coop_replace_regex": {
      "default": "^\\s*商务合作对接请点击",
      "type": "string"
    },
    "contact_field_regex": {
      "default": "^(地址|地點|地点|官网|官網|网址|網址|网站|網站|电话|電話|联系电话|联系方式|邮箱|郵箱|邮件|手机|手機|微信|公众号|公眾號|传真|傳真|Tel|Phone|Email|E-?mail|Add|Address|Web|Website)\\s*[：:]",
      "type": "string"
    },
    "contact_section_regex": {
      "default": "联系",
      "type": "string"
    },
    "content_start_signal": {
      "default": "firstImage",
      "type": "string"
    },
    "credit_line_regex": {
      "default": "^(本文来源|来源|出处|出品|作者|撰文|撰稿|文|编辑|责编|责任编辑|微信编辑|新媒体编辑|编者|审核|审校|复核|校对|翻译|编译|采访|设计|视觉|整理|统筹|策划)\\s*[：:｜|]\\s*\\S",
      "type": "string"
    },
    "english_font_size": {
      "default": 14,
      "type": "number"
    },
    "footer_note_regex": {
      "default": "^本文(?:未标注来源图片/数据均来自|作者\\s*[：:]|图片来源)|图片均来自",
      "type": "string"
    },
    "front_matter_scan_limit": {
      "default": 25,
      "type": "number"
    },
    "level1_regex": {
      "default": "^[一二三四五六七八九十百零]+\\s*[、.．]\\s*",
      "type": "string"
    },
    "level2_regex": {
      "default": "^[（(]\\s*[一二三四五六七八九十百零]+\\s*[)）]",
      "type": "string"
    },
    "own_source_regex": {
      "default": "(?i)^foodtalks",
      "type": "string"
    },
    "recommended_reading_regex": {
      "default": "^\\s*(相关阅读|推荐阅读)\\s*[：:]\\s*$",
      "type": "string"
    },
    "ref_item_regex": {
      "default": "^\\s*\\[\\d+\\]",
      "type": "string"
    },
    "ref_section_regex": {
      "default": "^(参考(来源|文献|资料|链接)|信息来源)\\s*[：:]?\\s*$",
      "type": "string"
    },
    "site_article_layout": {
      "default": true,
      "type": "boolean"
    },
    "site_byline_regex": {
      "default": "^本文为(.{1,40}?)原创",
      "type": "string"
    },
    "site_footer_start_regex": {
      "default": "^(提示\\s*[：:]\\s*$|[*＊]\\s*资讯投稿与商务合作|[*＊]?\\s*资讯投稿\\s*欢迎点击提交，商务合作请查看|加入微信群\\s*$|关注公众号\\s*$|点击获取更多全球食品资讯)",
      "type": "string"
    },
    "site_tip_source_regex": {
      "default": "^[*＊]?\\s*本文为(.{1,40}?)原创(?:《(.{1,120}?)》)?",
      "type": "string"
    },
    "tip_item_regex": {
      "default": "^\\s*[*＊·]",
      "type": "string"
    },
    "tip_label_regex": {
      "default": "^提示\\s*[：:]\\s*$",
      "type": "string"
    },
    "toc_marker_regex": {
      "default": "^目录\\s*$",
      "type": "string"
    }
  },
  "templates": {
    "biz_coop_replacement": "如有合作意向，请移至“{contact_section}”获取联系方式",
    "contact_tip": "*投稿与商务合作请在后台回复“商务合作”。",
    "original_tip": "*本文为FoodTalks原创，转载请底部留言。",
    "recommended_reading_note": "查看更多推荐阅读，请拉至文末点击“阅读原文”访问FoodTalks网站",
    "ref_header_label": "参考来源：",
    "repost_tip": "*本文为{source}原创{author}，转载请联系出处。{original_title}",
    "source_credit": "来源：{source}{source_id}"
  }
};

// 正文字体栈里跟在规则字体后面的回退字体
export const BODY_FALLBACK_FONTS = "system-ui, -apple-system, BlinkMacSystemFont, 'Helvetica Neue', 'Hiragino Sans GB', 'Microsoft YaHei UI', 'Microsoft YaHei', Arial, sans-serif";

// 规则里整块往返、不进参数表的结构化模块
export const STRUCTURED_RULE_MODULES = [
  "mctoc",
  "ft_series_materials",
  "asset_library",
  "bottom_blocks",
  "article_footer_defaults"
];
