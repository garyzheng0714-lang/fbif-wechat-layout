package main

import "time"

// beijing 北京时间。FixedZone 不依赖系统 tzdata，容器里也确定；全项目只此一份。
var beijing = time.FixedZone("CST", 8*3600)
