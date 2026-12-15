// Package beijing 北京时间：时段、日期、卡片上的时间都按它算，不看服务器时区。
package beijing

import "time"

// Zone 北京时间。FixedZone 不依赖系统 tzdata，容器里也确定；全项目只此一份。
var Zone = time.FixedZone("CST", 8*3600)
