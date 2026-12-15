package main

import (
	"fmt"
)

// 排版主服务和两条投稿线共享发布锁、文件和飞书续期任务。先核对配置和全部入口，
// 再等前任收完请求并释放文件。等待时由系统保留三个端口，启动后另查业务就绪。
func waitForLayoutOwner(addr string) error {
	if handoverEnv("FBIF_HANDOVER_READY") == "" {
		return nil
	}
	if _, err := authConfigFromEnvironment(); err != nil {
		return err
	}
	listeners, err := inheritedListeners()
	if err != nil {
		return err
	}
	if listeners[addr] == nil {
		return fmt.Errorf("missing API listener for %s", addr)
	}
	var enabled contribLines
	for _, line := range contribAllLines {
		why := contribLineMissing(line, enabled)
		if listeners[line.listenAddr] == nil {
			if why == "" {
				return fmt.Errorf("no listener for %s", line.name)
			}
			continue
		}
		if why != "" {
			return fmt.Errorf("invalid %s configuration: %s", line.name, why)
		}
		enabled = append(enabled, &contribPipeline{line: line})
	}
	if len(listeners) != 1+len(enabled) {
		return fmt.Errorf("unexpected layout listener count %d", len(listeners))
	}
	return waitForOwner()
}
