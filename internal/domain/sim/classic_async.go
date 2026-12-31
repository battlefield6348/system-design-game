package sim

import (
	"math/rand"
	"system-design-game/internal/domain/component"
)

// 需要背景工作的經典題：動態牆、YouTube、通知系統。規劃見 DESIGN_MODES.md。

func incidents(kinds ...FaultKind) func(*rand.Rand) []Event {
	return func(r *rand.Rand) []Event { return incidentsOf(r, kinds...) }
}

// --- 動態牆 ---

var (
	pushFeed   = Profile{ID: "push_feed", Name: "推送給粉絲", Path: "/feeds", Write: true, Async: true, InMemory: true, Method: "JOB"}
	newPost    = Profile{ID: "new_post", Name: "發動態", Path: "/posts", Write: true, Method: "POST", Job: &pushFeed, Fan: 20, JobOptional: true}
	starPost   = Profile{ID: "star_post", Name: "名人發動態", Path: "/posts", Write: true, Method: "POST", Job: &pushFeed, Fan: 400, JobOptional: true}
	readFeed   = Profile{ID: "read_feed", Name: "看動態牆", Path: "/feed", Cacheable: true, Method: "GET", PullJob: "push_feed", PullWeight: 5}
	readStar   = Profile{ID: "read_star", Name: "看名人動態", Path: "/star", Cacheable: true, Hot: 0.8, Method: "GET"}
	uploadMP4  = Profile{ID: "upload", Name: "上傳影片", Path: "/uploads", Static: true, Write: true, Weight: 4, Method: "POST", Job: &transcode, Fan: 3, SyncMS: 8000}
	transcode  = Profile{ID: "transcode", Name: "轉檔", Path: "/transcode", Static: true, Write: true, Async: true, Weight: 8, Method: "JOB"}
	sendOTP    = Profile{ID: "send_otp", Name: "寄驗證碼", Path: "/send/otp", Write: true, Async: true, To: []component.Type{component.ExternalAPI}, Ask: &checkSent, Method: "JOB"}
	sendPromo  = Profile{ID: "send_promo", Name: "寄活動信", Path: "/send/promo", Write: true, Async: true, To: []component.Type{component.ExternalAPI}, Ask: &checkSent, Method: "JOB"}
	checkSent  = Profile{ID: "check_sent", Name: "查有沒有寄過", Path: "/sent", Write: true, InMemory: true, Query: true, To: []component.Type{component.Cache, component.Database}, Method: "ASK"}
	askOTP     = Profile{ID: "ask_otp", Name: "要求驗證碼", Path: "/otp", Write: true, Method: "POST", Job: &sendOTP, Fan: 1, SyncMS: 1500}
	startPromo = Profile{ID: "start_promo", Name: "發起群發", Path: "/campaigns", Write: true, Method: "POST", Job: &sendPromo, Fan: 400, SyncMS: 1500}
	readInbox  = Profile{ID: "read_inbox", Name: "看通知匣", Path: "/inbox", Cacheable: true, Method: "GET"}
)

func newsFeed() *Level {
	mix := func(read, post float64) []Traffic { return []Traffic{{readFeed, read}, {newPost, post}} }
	return &Level{
		ID: "feed", Mode: Classic, Title: "動態牆（Twitter）", Summary: "發一則動態，要送到所有粉絲眼前。先推好，還是讀的時候再組？名人又該怎麼辦？",
		DurationSec: 540, GraceSec: 15, StarCost: 1250, StarSat: 0.98,
		Growth:     &Growth{PerHappy: 0.00003, PerUnhappy: 0.005, SlowMS: 500},
		Components: allComponents, Cluster: true,
		random: incidents(FaultCrash, FaultSlowDB, FaultCacheFlush, FaultDBCrash),
		Events: []Event{
			{AtSec: 0, Message: "社群平台上線：大家發動態，也不停滑動態牆。", Traffic: mix(40, 2), Add: []Rule{
				MaxDropRate("feed_ok", "動態牆丟棄率 < 1%", readFeed.ID, 1),
				MaxLatency("feed_fast", "動態牆延遲 < 300ms", readFeed.ID, 300),
				MustCompleteAt("feed_found", "動態牆要從快取或資料庫取得", readFeed.ID, component.Cache, component.Database),
				MaxDropRate("post_ok", "動態不可遺失（丟棄率 < 0.1%）", newPost.ID, 0.1),
				MustCompleteAt("post_saved", "動態必須寫進資料庫", newPost.ID, component.Database),
				JobWithin("push_fast", "用推送的話，10 秒內要送到粉絲牆上", pushFeed.ID, 10),
			}},
			{AtSec: 60, Message: "使用者開始邀朋友加入。", Forecast: "邀請好友活動要開始了。", Traffic: mix(60, 2)},
			{AtSec: 160, Message: "大家整天都在滑動態牆。", Forecast: "使用者停留的時間越來越長。", Traffic: mix(70, 3)},
			{AtSec: 240, Message: "名人進駐了！他發一則動態，要送給 400 個粉絲；大家也都擠著看他的頁面。", Forecast: "有名人要進駐。他的粉絲很多，而且所有人都會看同一個頁面。", LeadSec: 40,
				Traffic: []Traffic{{starPost, 0.2}, {readStar, 60}}, Add: []Rule{
					MaxDropRate("star_ok", "名人動態丟棄率 < 1%", readStar.ID, 1),
					MaxStale("star_fresh", "名人動態看到舊版的比例 < 15%", readStar.ID, 15),
				}},
			{AtSec: 340, Message: "熱門事件讓全站都在發文。", Forecast: "大型賽事即將開打，大家會邊看邊發文。", Traffic: mix(50, 3)},
		},
	}
}

// --- YouTube ---

func youTube() *Level {
	mix := func(seg, info, up float64) []Traffic {
		return []Traffic{{segment, seg}, {videoInfo, info}, {uploadMP4, up}}
	}
	return &Level{
		ID: "youtube", Mode: Classic, Title: "影片轉檔（YouTube）", Summary: "每支影片都要轉成三種畫質，又慢又吃機器。別讓上傳的人等，也別拖垮播放。",
		DurationSec: 540, GraceSec: 15, StarCost: 850, StarSat: 0.98,
		Growth:     &Growth{PerHappy: 0.00003, PerUnhappy: 0.005, SlowMS: 1500},
		Components: allComponents, Cluster: true,
		random: incidents(FaultCrash, FaultCacheFlush, FaultCDNDown, FaultWorker),
		Events: []Event{
			{AtSec: 0, Message: "影片平台上線：有人上傳，更多人觀看。上傳的影片要先轉檔才能播。", Traffic: mix(40, 20, 1), Add: []Rule{
				MaxDropRate("segment_ok", "播放影片丟棄率 < 1%", segment.ID, 1),
				MaxLatency("segment_fast", "播放影片延遲 < 200ms", segment.ID, 200),
				MustCompleteAt("segment_found", "影片要從 CDN 或物件儲存取得", segment.ID, component.CDN, component.ObjectStorage),
				MaxDropRate("info_ok", "影片資訊丟棄率 < 1%", videoInfo.ID, 1),
				MustCompleteAt("info_found", "影片資訊要從快取或資料庫查到", videoInfo.ID, component.Cache, component.Database),
				MaxDropRate("upload_ok", "上傳不可遺失（丟棄率 < 0.1%）", uploadMP4.ID, 0.1),
				MaxLatency("upload_fast", "上傳要在 1 秒內回應", uploadMP4.ID, 1000),
				MustCompleteAt("upload_saved", "上傳的影片必須存進物件儲存", uploadMP4.ID, component.ObjectStorage),
				JobWithin("transcode_fast", "轉檔要在 40 秒內完成", transcode.ID, 40),
				MaxDropRate("transcode_ok", "轉檔不可遺失（丟棄率 < 0.1%）", transcode.ID, 0.1),
				MustCompleteAt("transcode_saved", "轉好的影片必須存進物件儲存", transcode.ID, component.ObjectStorage),
			}},
			{AtSec: 60, Message: "創作者陸續加入。", Forecast: "有創作者想搬到你的平台。", Traffic: mix(50, 20, 1)},
			{AtSec: 160, Message: "觀眾越來越多。", Forecast: "幾支影片開始爆紅。", Traffic: mix(70, 40, 1)},
			{AtSec: 260, Message: "投稿大賽開始，上傳量暴增！", Forecast: "投稿大賽就要開始，上傳量會突然變成好幾倍，持續一分鐘。", LeadSec: 40, Traffic: mix(0, 0, 5)},
			{AtSec: 330, Message: "投稿大賽截止。", Traffic: mix(0, 0, -5)},
			{AtSec: 390, Message: "得獎影片公布，觀眾湧入。", Forecast: "得獎名單快公布了，觀眾都在等。", Traffic: mix(60, 40, 1)},
		},
	}
}

// --- 通知系統 ---

func notifications() *Level {
	mix := func(otp, inbox float64) []Traffic { return []Traffic{{askOTP, otp}, {readInbox, inbox}} }
	return &Level{
		ID: "notify", Mode: Classic, Title: "通知系統", Summary: "驗證碼要立刻送到，活動信一次好幾萬封。兩種擠在一起，誰先寄？",
		DurationSec: 540, GraceSec: 15, StarCost: 1050, StarSat: 0.98,
		Growth:     &Growth{PerHappy: 0.00003, PerUnhappy: 0.005, SlowMS: 800},
		Components: allComponents, Cluster: true,
		random: incidents(FaultCrash, FaultExtSlow, FaultDBCrash, FaultWorker),
		Events: []Event{
			{AtSec: 0, Message: "通知服務上線：使用者登入時要收驗證碼，平常會看通知匣。信要交給外部的寄信商寄。", Traffic: mix(5, 40), Add: []Rule{
				MaxDropRate("ask_ok", "要求驗證碼不可遺失（丟棄率 < 0.1%）", askOTP.ID, 0.1),
				MaxLatency("ask_fast", "要求驗證碼要在 500ms 內回應", askOTP.ID, 500),
				MustCompleteAt("ask_saved", "驗證碼必須寫進資料庫", askOTP.ID, component.Database),
				JobWithin("otp_fast", "驗證碼要在 5 秒內寄出", sendOTP.ID, 5),
				MaxDropRate("otp_ok", "驗證碼不可漏寄（丟棄率 < 0.1%）", sendOTP.ID, 0.1),
				MustCompleteAt("otp_sent", "驗證碼要由外部服務（寄信商）寄出", sendOTP.ID, component.ExternalAPI),
				MaxDuplicate("otp_once", "驗證碼不可重複寄（< 1%）", sendOTP.ID, 1),
				MaxDropRate("inbox_ok", "通知匣丟棄率 < 1%", readInbox.ID, 1),
				MustCompleteAt("inbox_found", "通知匣要從快取或資料庫取得", readInbox.ID, component.Cache, component.Database),
			}},
			{AtSec: 60, Message: "更多網站接上你的通知服務。", Forecast: "有幾個網站想用你的通知服務。", Traffic: mix(10, 60)},
			{AtSec: 150, Message: "行銷部門開始群發活動信。每發起一次，就是 400 封信。", Forecast: "行銷部門要開始群發活動信。信很多，但不急；驗證碼還是要馬上到。", LeadSec: 40,
				Traffic: []Traffic{{startPromo, 0.2}}, Add: []Rule{
					JobWithin("promo_done", "活動信要在 90 秒內寄完", sendPromo.ID, 90),
					MaxDropRate("promo_ok", "活動信不可漏寄（丟棄率 < 0.1%）", sendPromo.ID, 0.1),
					MustCompleteAt("promo_sent", "活動信要由外部服務（寄信商）寄出", sendPromo.ID, component.ExternalAPI),
					MaxDuplicate("promo_once", "活動信不可重複寄（< 1%）", sendPromo.ID, 1),
				}},
			{AtSec: 260, Message: "週年慶，活動信暴增！", Forecast: "週年慶快到了，活動信會變成好幾倍，持續一分鐘。", LeadSec: 40, Traffic: []Traffic{{startPromo, 0.8}}},
			{AtSec: 330, Message: "週年慶的信發完了。", Traffic: []Traffic{{startPromo, -0.8}}},
			{AtSec: 400, Message: "大家回來看通知匣。", Forecast: "收到活動信的人快要回來看通知匣了。", Traffic: mix(10, 80)},
		},
	}
}
