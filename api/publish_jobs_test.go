package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// 发布任务每个字段都填上，写盘的样子一个字节都不能变：字段分组、嵌到哪一层都不改盘上的 JSON（键名、顺序、写法）。
// 真要改任务字段，看过确认后用 GOLDEN_UPDATE=1 go test -run TestPublishJobEveryFieldOnDisk 重写。
func TestPublishJobEveryFieldOnDisk(t *testing.T) {
	golden := filepath.Join("testdata", "stores", "publish-job-every-field.json")
	var job publishJob
	fillEveryJSONField(reflect.ValueOf(&job).Elem(), "job")
	path := filepath.Join(t.TempDir(), "publish-jobs.json")
	store := newPublishJobStore(path)
	store.mu.Lock()
	err := store.writeLocked(publishJobDocument{NextID: job.ID + 1, Jobs: []publishJob{job}})
	store.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if os.Getenv("GOLDEN_UPDATE") != "" {
		if err := os.WriteFile(golden, got, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile(golden)
	if err != nil {
		t.Fatalf("没有样本 %s：GOLDEN_UPDATE=1 go test -run TestPublishJobEveryFieldOnDisk 生成后看过再提交", golden)
	}
	if !bytes.Equal(got, want) {
		t.Fatalf("发布任务写盘的样子变了；第一处不同：\n%s", firstDiffLine(string(want), string(got)))
	}
	var doc struct {
		Jobs []map[string]any `json:"jobs"`
	}
	if err := json.Unmarshal(want, &doc); err != nil || len(doc.Jobs) != 1 {
		t.Fatalf("样本读不出一条任务：%v", err)
	}
	for _, key := range publishJobJSONKeys(reflect.TypeOf(publishJob{})) {
		if _, ok := doc.Jobs[0][key]; !ok {
			t.Errorf("样本里没有 %q：每个字段都要填上才守得住", key)
		}
	}

	// 读出来原样写回，盘上一字不差。
	if err := os.WriteFile(path, want, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := roundTrip(&newPublishJobStore(path).durableDoc); err != nil {
		t.Fatal(err)
	}
	if again, _ := os.ReadFile(path); !bytes.Equal(again, want) {
		t.Fatalf("读出写回后变了：\n%s", firstDiffLine(string(want), string(again)))
	}
}

// fillEveryJSONField 按 JSON 键名给每个字段填一个确定的非零值，和字段嵌在哪一层无关。
func fillEveryJSONField(v reflect.Value, key string) {
	if v.Type() == reflect.TypeOf(json.RawMessage(nil)) {
		v.SetBytes([]byte(`"` + key + `"`))
		return
	}
	switch v.Kind() {
	case reflect.Struct:
		for i := 0; i < v.NumField(); i++ {
			f := v.Type().Field(i)
			name, skip := jsonFieldName(f)
			if skip {
				continue
			}
			if f.Anonymous && f.Type.Kind() == reflect.Struct {
				fillEveryJSONField(v.Field(i), key)
				continue
			}
			if v.Field(i).CanSet() {
				fillEveryJSONField(v.Field(i), name)
			}
		}
	case reflect.String:
		v.SetString(key)
	case reflect.Bool:
		v.SetBool(true)
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
		v.SetInt(int64(len(key)))
	case reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		v.SetUint(uint64(len(key)))
	case reflect.Float32, reflect.Float64:
		v.SetFloat(float64(len(key)) / 2)
	case reflect.Slice:
		s := reflect.MakeSlice(v.Type(), 1, 1)
		fillEveryJSONField(s.Index(0), key)
		v.Set(s)
	case reflect.Map:
		m := reflect.MakeMap(v.Type())
		k := reflect.New(v.Type().Key()).Elem()
		fillEveryJSONField(k, key+"_key")
		val := reflect.New(v.Type().Elem()).Elem()
		fillEveryJSONField(val, key)
		m.SetMapIndex(k, val)
		v.Set(m)
	case reflect.Pointer:
		p := reflect.New(v.Type().Elem())
		fillEveryJSONField(p.Elem(), key)
		v.Set(p)
	case reflect.Interface:
		v.Set(reflect.ValueOf(key))
	}
}

func jsonFieldName(f reflect.StructField) (string, bool) {
	tag := f.Tag.Get("json")
	if tag == "-" {
		return "", true
	}
	if name, _, _ := strings.Cut(tag, ","); name != "" {
		return name, false
	}
	return f.Name, !f.IsExported() && !f.Anonymous
}

// publishJobJSONKeys 任务顶层的全部 JSON 键（嵌入的结构体摊平）。
func publishJobJSONKeys(t reflect.Type) []string {
	var keys []string
	for i := 0; i < t.NumField(); i++ {
		f := t.Field(i)
		name, skip := jsonFieldName(f)
		if skip {
			continue
		}
		if f.Anonymous && f.Type.Kind() == reflect.Struct && f.Tag.Get("json") == "" {
			keys = append(keys, publishJobJSONKeys(f.Type)...)
			continue
		}
		if f.IsExported() {
			keys = append(keys, name)
		}
	}
	return keys
}
